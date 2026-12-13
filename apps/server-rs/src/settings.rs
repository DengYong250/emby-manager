use crate::*;
use axum::{
    body::Bytes,
    extract::{ConnectInfo, DefaultBodyLimit},
    Extension,
};
use std::{
    collections::HashMap,
    net::SocketAddr,
    sync::{LazyLock, Mutex},
    time::Duration,
};
use subtle::ConstantTimeEq;

pub fn routes() -> Router<App> {
    Router::new()
        .route("/api/admin/account", post(account))
        .route("/api/admin/settings", get(settings).post(save_emby))
        .route("/api/admin/settings/test", post(test_emby))
        .route("/api/admin/settings/display", post(save_display))
        .route("/api/admin/settings/tmdb", post(save_tmdb))
        .route(
            "/api/me/avatar",
            put(update_avatar).layer(DefaultBodyLimit::max(PIXEL_BYTES)),
        )
        .route("/api/avatars/{id}", get(image))
}

type Peer = Option<Extension<ConnectInfo<SocketAddr>>>;
fn client_ip(s: &App, h: &HeaderMap, peer: Peer) -> String {
    if !s.preview {
        if let Some(ip) = h
            .get("x-forwarded-for")
            .and_then(|v| v.to_str().ok())
            .and_then(|v| v.split(',').next())
        {
            return ip.trim().to_owned();
        }
    }
    peer.map(|Extension(ConnectInfo(addr))| addr.ip().to_string())
        .unwrap_or_default()
}

fn limit(ip: &str, max: u32, window: i64) -> Api<()> {
    static HITS: LazyLock<Mutex<HashMap<(u32, String), (i64, u32)>>> =
        LazyLock::new(Default::default);
    let mut hits = HITS.lock().unwrap();
    let t = now();
    hits.retain(|_, (until, _)| *until > t);
    let (until, count) = hits.entry((max, ip.to_owned())).or_insert((t + window, 0));
    if *count >= max {
        return Err(err(
            429,
            format!("操作太频繁，请 {} 秒后再试", (*until - t + 999) / 1000),
        ));
    }
    *count += 1;
    Ok(())
}

fn env_value(name: &str, fallback: &str) -> String {
    std::env::var(name)
        .ok()
        .filter(|v| !v.is_empty())
        .unwrap_or_else(|| fallback.to_owned())
}

async fn admin_name(s: &App) -> Api<String> {
    Ok(s.setting("admin_user")
        .await?
        .filter(|v| !v.is_empty())
        .unwrap_or_else(|| env_value("ADMIN_USER", "dy").trim().to_owned()))
}

async fn set_pair(s: &App, a: (&str, &str), b: (&str, &str)) -> Api<()> {
    sqlx::query("INSERT INTO settings (key,value) VALUES (?,?),(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value")
        .bind(a.0).bind(a.1).bind(b.0).bind(b.1).execute(&s.db).await?;
    Ok(())
}

fn field<'a>(b: &'a Value, key: &str) -> Api<Option<&'a str>> {
    if !b.is_object() && !b.is_null() {
        return Err(err(400, "参数不合法"));
    }
    b.get(key)
        .map(|v| v.as_str().ok_or_else(|| err(400, "参数不合法")))
        .transpose()
}

fn trimmed<'a>(b: &'a Value, key: &str, max: usize) -> Api<&'a str> {
    let v = field(b, key)?.unwrap_or_default().trim();
    if v.encode_utf16().count() > max {
        return Err(err(400, "参数不合法"));
    }
    Ok(v)
}

async fn account(State(s): State<App>, h: HeaderMap, peer: Peer, Json(b): Json<Value>) -> Api {
    s.admin(&h).await?;
    let ip = client_ip(&s, &h, peer);
    limit(&ip, 20, 900_000)?;
    let current = field(&b, "currentPassword")?
        .filter(|p| !p.is_empty())
        .ok_or_else(|| err(400, "请输入当前密码"))?;
    let username = field(&b, "username")?.map(str::trim);
    if let Some(name) = username {
        match name.encode_utf16().count() {
            0..=1 => return Err(err(400, "账号至少 2 个字符")),
            33.. => return Err(err(400, "账号最多 32 个字符")),
            _ => (),
        }
    }
    let password = field(&b, "newPassword")?;
    if let Some(p) = password {
        match p.encode_utf16().count() {
            0..=7 => return Err(err(400, "新密码至少 8 位")),
            129.. => return Err(err(400, "新密码最多 128 位")),
            _ => (),
        }
    }
    let valid = match s
        .setting("admin_password_hash")
        .await?
        .filter(|v| !v.is_empty())
    {
        Some(hash) => auth::verify(current, &hash).await?,
        None => bool::from(
            current
                .as_bytes()
                .ct_eq(env_value("ADMIN_PASSWORD", "").as_bytes()),
        ),
    };
    if !valid {
        return Err(err(403, "当前密码不对"));
    }
    if username.is_none() && password.is_none() {
        return Err(err(400, "没有要修改的内容"));
    }
    let old_name = admin_name(&s).await?;
    let name = username.unwrap_or(&old_name).trim();
    let hash = auth::hash(password.unwrap_or(current)).await?;
    set_pair(&s, ("admin_user", name), ("admin_password_hash", &hash)).await?;
    s.audit(
        "admin",
        "admin.account.update",
        &ip,
        json!({"username":name,"passwordChanged":password.is_some()}),
    )
    .await?;
    Ok(Json(json!({"ok":true,"adminUser":name})))
}

fn http_prefix(v: &str) -> bool {
    v.split_once("://").is_some_and(|(scheme, _)| {
        scheme.eq_ignore_ascii_case("http") || scheme.eq_ignore_ascii_case("https")
    })
}

pub fn normalize_member_emby_url(v: &str) -> Option<String> {
    if v.is_empty() {
        return Some(String::new());
    }
    if !http_prefix(v) || v.contains(['\\', '?', '#']) || v.contains(char::is_whitespace) {
        return None;
    }
    let url = url::Url::parse(v).ok()?;
    if !url.username().is_empty() || url.password().is_some() {
        return None;
    }
    Some(format!(
        "{}{}",
        url.origin().ascii_serialization(),
        url.path().trim_end_matches('/')
    ))
}

pub async fn library_poster_source(s: &App) -> Api<&'static str> {
    Ok(
        if s.setting("library_poster_source").await?.as_deref() == Some("tmdb") {
            "tmdb"
        } else {
            "emby"
        },
    )
}

pub async fn display_settings(s: &App) -> Api<Value> {
    // A saved empty string explicitly hides the legacy environment URL.
    let raw = s
        .setting("emby_public_url")
        .await?
        .unwrap_or_else(|| env_value("EMBY_PUBLIC_URL", "").trim().to_owned());
    Ok(
        json!({"embyPublicUrl":normalize_member_emby_url(&raw).unwrap_or_default(),"libraryPosterSource":library_poster_source(s).await?}),
    )
}

async fn save_display(State(s): State<App>, h: HeaderMap, Json(b): Json<Value>) -> Api {
    s.admin(&h).await?;
    let raw = field(&b, "embyPublicUrl")?
        .ok_or_else(|| err(400, "展示设置不合法"))?
        .trim();
    if raw.encode_utf16().count() > 300 {
        return Err(err(400, "成员访问地址最多 300 个字符"));
    }
    let source = match b["libraryPosterSource"].as_str() {
        Some(v @ ("emby" | "tmdb")) => v,
        _ => return Err(err(400, "展示设置不合法")),
    };
    let url = normalize_member_emby_url(raw).ok_or_else(|| {
        err(
            400,
            "请输入有效的 http:// 或 https:// 地址，不要包含账号、查询参数或片段",
        )
    })?;
    set_pair(
        &s,
        ("emby_public_url", &url),
        ("library_poster_source", source),
    )
    .await?;
    let mut result = json!({"embyPublicUrl":url,"libraryPosterSource":source});
    s.audit("admin", "settings.update", "display", result.clone())
        .await?;
    result["ok"] = json!(true);
    Ok(Json(result))
}

fn mask(v: &str) -> String {
    let units: Vec<_> = v.encode_utf16().collect();
    match units.len() {
        0 => String::new(),
        1..=10 => "••••••••".to_owned(),
        n => format!(
            "{}••••{}",
            String::from_utf16_lossy(&units[..4]),
            String::from_utf16_lossy(&units[n - 4..])
        ),
    }
}

pub async fn tmdb_credentials(s: &App) -> Api<(String, String, &'static str)> {
    let key = s
        .setting("tmdb_api_key")
        .await?
        .unwrap_or_default()
        .trim()
        .to_owned();
    let token = s
        .setting("tmdb_read_token")
        .await?
        .unwrap_or_default()
        .trim()
        .to_owned();
    if !key.is_empty() || !token.is_empty() {
        return Ok((key, token, "panel"));
    }
    let key = env_value("TMDB_API_KEY", "").trim().to_owned();
    let token = env_value("TMDB_READ_TOKEN", "").trim().to_owned();
    let source = if key.is_empty() && token.is_empty() {
        "none"
    } else {
        "env"
    };
    Ok((key, token, source))
}

async fn tmdb_state(s: &App) -> Api<Value> {
    let (key, token, source) = tmdb_credentials(s).await?;
    Ok(
        json!({"configured":source != "none","source":source,"apiKeySet":!key.is_empty(),"apiKeyMasked":mask(&key),
        "readTokenSet":!token.is_empty(),"readTokenMasked":mask(&token)}),
    )
}

async fn save_tmdb(State(s): State<App>, h: HeaderMap, Json(b): Json<Value>) -> Api {
    s.admin(&h).await?;
    let key = trimmed(&b, "apiKey", 200)?;
    let token = trimmed(&b, "readToken", 1000)?;
    let clear = match b.get("clear") {
        None => false,
        Some(Value::Bool(v)) => *v,
        _ => return Err(err(400, "参数不合法")),
    };
    let detail = if clear {
        sqlx::query("DELETE FROM settings WHERE key IN ('tmdb_api_key','tmdb_read_token')")
            .execute(&s.db)
            .await?;
        json!({"cleared":true})
    } else {
        match (key, token) {
            ("", "") => return Err(err(400, "填一个 API Key 或 Read Token")),
            ("", _) => s.set("tmdb_read_token", token).await?,
            (_, "") => s.set("tmdb_api_key", key).await?,
            _ => set_pair(&s, ("tmdb_api_key", key), ("tmdb_read_token", token)).await?,
        }
        json!({"apiKeyChanged":!key.is_empty(),"readTokenChanged":!token.is_empty()})
    };
    s.audit("admin", "settings.update", "tmdb", detail).await?;
    let mut state = tmdb_state(&s).await?;
    state["ok"] = json!(true);
    Ok(Json(state))
}

async fn source(s: &App, key: &str) -> Api<&'static str> {
    Ok(if s.setting(key).await?.is_some_and(|v| !v.is_empty()) {
        "panel"
    } else {
        "env"
    })
}

async fn settings(State(s): State<App>, h: HeaderMap) -> Api {
    s.admin(&h).await?;
    let key = s.emby_key().await?;
    let tmdb = tmdb_state(&s).await?;
    let display = display_settings(&s).await?;
    let panel = env_value("PANEL_PUBLIC_URL", "http://127.0.0.1:8989");
    Ok(Json(json!({
        "baseUrl":s.emby_url().await?,"baseUrlSource":source(&s,"emby_base_url").await?,
        "apiKeySet":!key.is_empty(),"apiKeyMasked":mask(&key),"apiKeySource":source(&s,"emby_api_key").await?,
        "panelUrl":panel.strip_suffix('/').unwrap_or(&panel),"adminUser":admin_name(&s).await?,
        "tmdbConfigured":tmdb["configured"],"tmdb":tmdb,
        "embyPublicUrl":display["embyPublicUrl"],"libraryPosterSource":display["libraryPosterSource"]
    })))
}

fn base_url(b: &Value) -> Api<Option<&str>> {
    let Some(raw) = field(b, "baseUrl")? else {
        return Ok(None);
    };
    let v = raw.trim();
    if v.encode_utf16().count() > 300 || !http_prefix(v) {
        return Err(err(400, "地址需要以 http:// 或 https:// 开头"));
    }
    Ok(Some(v.trim_end_matches('/')))
}

async fn system_info(s: &App, base: &str, key: &str) -> Api<Value> {
    let offline = |_| err(502, "连不上这个地址，请检查域名、端口和反向代理");
    let res = s
        .http
        .get(format!("{base}/emby/System/Info"))
        .header("X-Emby-Token", key)
        .header("X-Emby-Client", "EmbyPanel")
        .header("X-Emby-Client-Version", "1.0.0")
        .header("X-Emby-Device-Name", "EmbyPanel")
        .timeout(Duration::from_secs(8))
        .send()
        .await
        .map_err(offline)?;
    let status = res.status();
    if !status.is_success() {
        return Err(match status.as_u16() {
            401 | 403 => err(502, "Emby 拒绝了这次请求，API Key 可能不对"),
            404 => err(502, "这个地址上没有 Emby 接口（404）"),
            code => err(
                502,
                format!(
                    "Emby 返回 {code}：{}",
                    res.text()
                        .await
                        .map_err(offline)?
                        .chars()
                        .take(120)
                        .collect::<String>()
                ),
            ),
        });
    }
    res.json()
        .await
        .map_err(|_| err(502, "Emby 返回的数据不合法"))
}

async fn test_emby(State(s): State<App>, h: HeaderMap, Json(b): Json<Value>) -> Api {
    s.admin(&h).await?;
    let base = match base_url(&b)? {
        Some(v) => v.to_owned(),
        None => s.emby_url().await?,
    };
    let key = match trimmed(&b, "apiKey", 300)? {
        "" => s.emby_key().await?,
        v => v.to_owned(),
    };
    if key.is_empty() {
        return Err(err(400, "还没有 API Key，先在 Emby 后台生成一个"));
    }
    let info = system_info(&s, &base, &key).await?;
    Ok(Json(
        json!({"ok":true,"baseUrl":base,"name":info["ServerName"],"version":info["Version"],"os":info["OperatingSystem"]}),
    ))
}

async fn save_emby(State(s): State<App>, h: HeaderMap, Json(b): Json<Value>) -> Api {
    s.admin(&h).await?;
    let base = base_url(&b)?.ok_or_else(|| err(400, "参数不合法"))?;
    let new_key = trimmed(&b, "apiKey", 300)?;
    if new_key.is_empty() {
        s.set("emby_base_url", base).await?;
    } else {
        set_pair(&s, ("emby_base_url", base), ("emby_api_key", new_key)).await?;
    }
    s.audit(
        "admin",
        "settings.update",
        "emby",
        json!({"baseUrl":base,"keyChanged":!new_key.is_empty()}),
    )
    .await?;
    let key = s.emby_key().await?;
    let (connected, detail) = match system_info(&s, base, &key).await {
        Ok(info) => (
            true,
            format!(
                "{} · {}",
                info["ServerName"].as_str().unwrap_or("undefined"),
                info["Version"].as_str().unwrap_or("undefined")
            ),
        ),
        Err(e) => (false, e.message),
    };
    Ok(Json(
        json!({"ok":true,"baseUrl":base,"connected":connected,"detail":detail,"keyChanged":!new_key.is_empty(),
        "apiKeySet":!key.is_empty(),"apiKeyMasked":mask(&key),"baseUrlSource":"panel","apiKeySource":source(&s,"emby_api_key").await?}),
    ))
}

const SIZE: usize = 256;
const PIXEL_BYTES: usize = SIZE * SIZE * 4;
const PRESETS: &[&str] = &[
    "adventurer-clover",
    "adventurer-cosmo",
    "adventurer-scout",
    "adventurer-kumo",
    "adventurer-poppy",
    "adventurer-miso",
    "pixel-mika",
    "pixel-nori",
    "pixel-scout",
    "pixel-pip",
    "pixel-cosmo",
    "pixel-bean",
    "peeps-mika",
    "peeps-nori",
    "peeps-miso",
    "peeps-basil",
    "peeps-olive",
    "peeps-echo",
    "projector",
    "clapper",
    "moon",
    "mountain",
    "wave",
    "planet",
];

fn describe_avatar(preset: Option<&str>, id: Option<&str>) -> Value {
    if let Some(p) = preset {
        return json!({"src":format!("/avatars/{p}.svg"),"preset":p});
    }
    id.map(|v| json!({"src":format!("/api/avatars/{v}"),"preset":null}))
        .unwrap_or(Value::Null)
}

pub async fn get_avatar(s: &App, owner: i64) -> Api<Value> {
    let row = sqlx::query("SELECT preset,image_id FROM panel_avatars WHERE owner_id=?")
        .bind(owner)
        .fetch_optional(&s.db)
        .await?;
    Ok(row
        .map(|r| describe_avatar(r.get("preset"), r.get("image_id")))
        .unwrap_or(Value::Null))
}

fn image_id() -> String {
    let mut bytes = rand::random::<[u8; 16]>();
    bytes[6] = bytes[6] & 0x0f | 0x40;
    bytes[8] = bytes[8] & 0x3f | 0x80;
    let v = hex::encode(bytes);
    format!(
        "{}-{}-{}-{}-{}",
        &v[..8],
        &v[8..12],
        &v[12..16],
        &v[16..20],
        &v[20..]
    )
}

async fn update_avatar(State(s): State<App>, h: HeaderMap, peer: Peer, body: Bytes) -> Api {
    limit(&client_ip(&s, &h, peer), 12, 60_000)?;
    let owner = s.member(&h).await?["id"]
        .as_i64()
        .ok_or_else(|| err(401, "请先登录"))?;
    let mime = h
        .get("content-type")
        .and_then(|v| v.to_str().ok())
        .unwrap_or_default()
        .split(';')
        .next()
        .unwrap_or_default()
        .trim()
        .to_ascii_lowercase();
    let (preset, id, png) = match mime.as_str() {
        "application/octet-stream" => {
            if body.len() != PIXEL_BYTES {
                return Err(err(400, "图片数据不完整，请重新选择图片"));
            }
            (None, Some(image_id()), Some(encode_png(&body)))
        }
        "application/json" => {
            let invalid = || err(400, "请选择有效的头像");
            let b: Value = serde_json::from_slice(&body).map_err(|_| invalid())?;
            let fields = b.as_object().filter(|o| o.len() == 1).ok_or_else(invalid)?;
            match fields.get("preset") {
                Some(Value::Null) => {
                    sqlx::query("DELETE FROM panel_avatars WHERE owner_id=?")
                        .bind(owner)
                        .execute(&s.db)
                        .await?;
                    return Ok(Json(json!({"avatar":null})));
                }
                Some(Value::String(p)) if PRESETS.contains(&p.as_str()) => {
                    (Some(p.clone()), None, None)
                }
                _ => return Err(invalid()),
            }
        }
        _ => return Err(err(415, "不支持的图片格式")),
    };
    sqlx::query("INSERT INTO panel_avatars(owner_id,member_id,preset,image_id,png) VALUES (?,?,?,?,?)
        ON CONFLICT(owner_id) DO UPDATE SET preset=excluded.preset,image_id=excluded.image_id,png=excluded.png")
        .bind(owner).bind((owner != 0).then_some(owner)).bind(preset.as_deref()).bind(id.as_deref()).bind(png)
        .execute(&s.db).await?;
    Ok(Json(
        json!({"avatar":describe_avatar(preset.as_deref(),id.as_deref())}),
    ))
}

async fn image(State(s): State<App>, h: HeaderMap, Path(id): Path<String>) -> Api<Response> {
    s.member(&h).await?;
    let missing = || err(404, "头像不存在");
    if id.len() != 36
        || !id.bytes().enumerate().all(|(i, c)| match i {
            8 | 13 | 18 | 23 => c == b'-',
            _ => c.is_ascii_hexdigit(),
        })
    {
        return Err(missing());
    }
    let png: Vec<u8> = sqlx::query_scalar("SELECT png FROM panel_avatars WHERE image_id=?")
        .bind(id)
        .fetch_optional(&s.db)
        .await?
        .ok_or_else(missing)?;
    Ok((
        [
            ("cache-control", "private, no-store"),
            ("cross-origin-resource-policy", "same-origin"),
            ("x-content-type-options", "nosniff"),
            ("content-type", "image/png"),
        ],
        png,
    )
        .into_response())
}

fn chunk(out: &mut Vec<u8>, kind: &[u8; 4], data: &[u8]) {
    out.extend_from_slice(&(data.len() as u32).to_be_bytes());
    out.extend_from_slice(kind);
    out.extend_from_slice(data);
    let mut crc = u32::MAX;
    for &byte in kind.iter().chain(data) {
        crc ^= byte as u32;
        for _ in 0..8 {
            crc = (crc >> 1) ^ (0xedb88320 & 0u32.wrapping_sub(crc & 1));
        }
    }
    out.extend_from_slice(&(!crc).to_be_bytes());
}

// The browser sends only RGBA pixels. Store each unfiltered scanline as one
// DEFLATE stored block inside a zlib stream, with Adler-32 over the raw rows.
fn encode_png(pixels: &[u8]) -> Vec<u8> {
    let mut data = Vec::with_capacity(PIXEL_BYTES + SIZE * 6 + 6);
    data.extend_from_slice(&[0x78, 0x01]);
    let (mut a, mut b) = (1u32, 0u32);
    for (y, row) in pixels.chunks_exact(SIZE * 4).enumerate() {
        let len = (row.len() + 1) as u16;
        data.push(u8::from(y + 1 == SIZE));
        data.extend_from_slice(&len.to_le_bytes());
        data.extend_from_slice(&(!len).to_le_bytes());
        data.push(0);
        data.extend_from_slice(row);
        for byte in std::iter::once(0).chain(row.iter().copied()) {
            a = (a + byte as u32) % 65521;
            b = (b + a) % 65521;
        }
    }
    data.extend_from_slice(&((b << 16) | a).to_be_bytes());
    let mut png = Vec::with_capacity(data.len() + 57);
    png.extend_from_slice(b"\x89PNG\r\n\x1a\n");
    let mut header = [0u8; 13];
    header[..4].copy_from_slice(&(SIZE as u32).to_be_bytes());
    header[4..8].copy_from_slice(&(SIZE as u32).to_be_bytes());
    header[8..10].copy_from_slice(&[8, 6]);
    chunk(&mut png, b"IHDR", &header);
    chunk(&mut png, b"IDAT", &data);
    chunk(&mut png, b"IEND", &[]);
    png
}
