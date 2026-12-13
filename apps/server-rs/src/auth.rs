use crate::*;
use axum::{
    extract::{ConnectInfo, Request},
    http::{header::SET_COOKIE, StatusCode},
    middleware::{from_fn, Next},
};
use chrono::{DateTime, SecondsFormat, Utc};
use std::{
    collections::HashMap,
    env::var,
    net::SocketAddr,
    sync::{Arc, Mutex},
    time::{Duration, Instant},
};
use subtle::ConstantTimeEq;

pub fn routes() -> Router<App> {
    let buckets = Arc::new(Mutex::new(HashMap::new()));
    Router::new()
        .route("/api/login", post(login))
        .route("/api/setup/test", post(test_setup))
        .route("/api/setup", post(setup))
        .route_layer(from_fn(move |mut req: Request, next: Next| {
            let buckets = buckets.clone();
            async move {
                let (limit, seconds) = match req.uri().path() {
                    "/api/login" => (30, 900),
                    "/api/setup/test" => (20, 600),
                    _ => (10, 3600),
                };
                let ip = req
                    .headers()
                    .get("x-forwarded-for")
                    .and_then(|v| v.to_str().ok())
                    .and_then(|v| v.split(',').next()?.trim().parse::<std::net::IpAddr>().ok())
                    .or_else(|| {
                        req.extensions()
                            .get::<ConnectInfo<SocketAddr>>()
                            .map(|v| v.0.ip())
                    })
                    .map(|v| v.to_string())
                    .unwrap_or_default();
                {
                    let mut map = buckets.lock().unwrap();
                    let time = Instant::now();
                    map.retain(|_, (until, _)| *until > time);
                    let (until, count) = map
                        .entry((seconds, ip.clone()))
                        .or_insert((time + Duration::from_secs(seconds), 0));
                    if *count >= limit {
                        let wait = (*until - time).as_secs_f64().ceil() as u64;
                        let msg = format!("操作太频繁，请 {wait} 秒后再试");
                        return (
                            StatusCode::TOO_MANY_REQUESTS,
                            [("retry-after", wait.to_string())],
                            Json(json!({"statusCode":429,"error":msg,"message":msg})),
                        )
                            .into_response();
                    }
                    *count += 1;
                }
                req.extensions_mut().insert(ClientIp(ip));
                next.run(req).await
            }
        }))
        .route("/api/admin/logout", post(logout))
        .route("/api/logout", post(logout))
        .route("/api/admin/me", get(admin_me))
        .route("/api/me", get(me))
        .route("/api/setup/status", get(status))
}

#[derive(Clone)]
struct ClientIp(String);

// Node's crypto.scryptSync defaults: N=16384, r=8, p=1.
async fn derive(password: &str, salt: Vec<u8>, len: usize) -> Api<Vec<u8>> {
    static SLOTS: tokio::sync::Semaphore = tokio::sync::Semaphore::const_new(4);
    let permit = SLOTS.acquire().await.unwrap();
    let password = password.to_owned();
    tokio::task::spawn_blocking(move || {
        let _permit = permit;
        let mut out = vec![0; len];
        let params = scrypt::Params::new(14, 8, 1, 64).unwrap();
        scrypt::scrypt(password.as_bytes(), &salt, &params, &mut out)
            .map_err(|_| err(500, "密码处理失败"))?;
        Ok(out)
    })
    .await
    .map_err(|_| err(500, "密码处理失败"))?
}

pub async fn hash(password: &str) -> Api<String> {
    let salt = rand::random::<[u8; 16]>();
    let key = derive(password, salt.to_vec(), 64).await?;
    Ok(format!("scrypt${}${}", hex::encode(salt), hex::encode(key)))
}

pub async fn verify(password: &str, stored: &str) -> Api<bool> {
    let Some((salt, key)) = stored
        .strip_prefix("scrypt$")
        .and_then(|v| v.split_once('$'))
    else {
        return Ok(false);
    };
    let (Ok(salt), Ok(key)) = (hex::decode(salt), hex::decode(key)) else {
        return Ok(false);
    };
    if salt.is_empty() || key.is_empty() {
        return Ok(false);
    }
    let actual = derive(password, salt, key.len()).await?;
    Ok(actual.ct_eq(&key).into())
}

async fn admin_name(s: &App) -> Api<String> {
    Ok(s.setting("admin_user")
        .await?
        .filter(|v| !v.is_empty())
        .unwrap_or_else(|| {
            var("ADMIN_USER")
                .ok()
                .filter(|v| !v.is_empty())
                .unwrap_or_else(|| "dy".into())
                .trim()
                .to_owned()
        }))
}

async fn initialized(s: &App) -> Api<bool> {
    Ok(!s
        .setting("admin_password_hash")
        .await?
        .unwrap_or_default()
        .is_empty()
        || !var("ADMIN_PASSWORD").unwrap_or_default().is_empty())
}

fn expiry(row: &Value) -> Option<i64> {
    let value = row["expires_at"].as_str()?;
    if let Ok(date) = DateTime::parse_from_rfc3339(value) {
        return Some(date.timestamp_millis());
    }
    let date = chrono::NaiveDateTime::parse_from_str(value, "%Y-%m-%d %H:%M:%S%.f")
        .ok()
        .or_else(|| {
            chrono::NaiveDate::parse_from_str(value, "%Y-%m-%d")
                .ok()?
                .and_hms_opt(0, 0, 0)
        })?;
    Some(date.and_utc().timestamp_millis())
}

fn disabled(row: &Value) -> bool {
    row["disabled"].as_i64().unwrap_or_default() != 0 || row["disabled"] == true
}

impl App {
    fn cookie_name(&self) -> &'static str {
        if self.preview {
            "ep_preview_session"
        } else {
            "ep_session"
        }
    }

    fn cookie_id<'a>(&self, h: &'a HeaderMap) -> Option<&'a str> {
        h.get_all("cookie")
            .iter()
            .filter_map(|v| v.to_str().ok())
            .flat_map(|v| v.split(';'))
            .find_map(|v| {
                let (name, id) = v.trim().split_once('=')?;
                (name == self.cookie_name() && !id.is_empty()).then_some(id)
            })
    }

    async fn create_session(&self, h: &HeaderMap, ip: &str, user_id: Option<i64>) -> Api<String> {
        let role = if user_id.is_some() { "member" } else { "admin" };
        let id = hex::encode(rand::random::<[u8; 32]>());
        let days = var("SESSION_DAYS")
            .ok()
            .and_then(|v| v.parse::<f64>().ok())
            .unwrap_or(7.0);
        let seconds = (days * 86400.) as i64;
        let time = now();
        let expires = DateTime::<Utc>::from_timestamp_millis(
            time.saturating_add(seconds.saturating_mul(1000)),
        )
        .ok_or_else(|| err(500, "SESSION_DAYS 不合法"))?
        .to_rfc3339_opts(SecondsFormat::Millis, true);
        if self.preview {
            let mut sessions = self.preview_sessions.lock().await;
            sessions.retain(|_, row| expiry(row).is_some_and(|t| t > time));
            sessions.insert(
                id.clone(),
                json!({"id":id,"role":role,"user_id":user_id,"expires_at":expires}),
            );
        } else {
            let ua: String = h
                .get("user-agent")
                .and_then(|v| v.to_str().ok())
                .unwrap_or_default()
                .chars()
                .take(200)
                .collect();
            sqlx::query(
                "INSERT INTO sessions (id,user_id,role,expires_at,ip,ua) VALUES (?,?,?,?,?,?)",
            )
            .bind(&id)
            .bind(user_id)
            .bind(role)
            .bind(expires)
            .bind(ip)
            .bind(ua)
            .execute(&self.db)
            .await?;
        }
        let secure = if !self.preview && var("COOKIE_SECURE").as_deref() == Ok("1") {
            "; Secure"
        } else {
            ""
        };
        Ok(format!(
            "{}={id}; Max-Age={seconds}; Path=/; HttpOnly; SameSite=Lax{secure}",
            self.cookie_name()
        ))
    }

    async fn delete_session(&self, id: &str) -> Api<()> {
        if self.preview {
            self.preview_sessions.lock().await.remove(id);
        } else {
            sqlx::query("DELETE FROM sessions WHERE id=?")
                .bind(id)
                .execute(&self.db)
                .await?;
        }
        Ok(())
    }

    pub async fn session(&self, h: &HeaderMap) -> Api<Option<Value>> {
        let Some(id) = self.cookie_id(h) else {
            return Ok(None);
        };
        let row = if self.preview {
            self.preview_sessions.lock().await.get(id).cloned()
        } else {
            sqlx::query("SELECT id,user_id,role,expires_at FROM sessions WHERE id=?")
                .bind(id)
                .fetch_optional(&self.db)
                .await?
                .as_ref()
                .map(row_json)
        };
        if let Some(ref session) = row {
            if !expiry(session).is_some_and(|t| t >= now()) {
                self.delete_session(id).await?;
                return Ok(None);
            }
        }
        Ok(row)
    }

    pub async fn admin(&self, h: &HeaderMap) -> Api<()> {
        if !self.session(h).await?.is_some_and(|v| v["role"] == "admin") {
            return Err(err(401, "需要管理员登录"));
        }
        Ok(())
    }

    pub async fn member(&self, h: &HeaderMap) -> Api<Value> {
        let session = self.session(h).await?.ok_or_else(|| err(401, "请先登录"))?;
        if session["role"] == "admin" {
            return Ok(
                json!({"id":0,"name":"管理员","emby_user_id":null,"disabled":0,"expires_at":null}),
            );
        }
        let id = session["user_id"]
            .as_i64()
            .filter(|id| *id != 0)
            .ok_or_else(|| err(401, "会话已失效，请重新登录"))?;
        let row = sqlx::query("SELECT * FROM panel_users WHERE id=?")
            .bind(id)
            .fetch_optional(&self.db)
            .await?
            .as_ref()
            .map(row_json)
            .ok_or_else(|| err(401, "账号不存在"))?;
        if disabled(&row) || expiry(&row).is_some_and(|t| t < now()) {
            return Err(err(403, "账号已停用或已过期，请联系管理员"));
        }
        Ok(row)
    }
}

fn with_cookie(cookie: String, body: Value) -> Api<Response> {
    Ok(([(SET_COOKIE, cookie)], Json(body)).into_response())
}

async fn logout(State(s): State<App>, h: HeaderMap) -> Api<Response> {
    if let Some(id) = s.cookie_id(&h) {
        s.delete_session(id).await?;
    }
    with_cookie(
        format!(
            "{}=; Max-Age=0; Path=/; Expires=Thu, 01 Jan 1970 00:00:00 GMT",
            s.cookie_name()
        ),
        json!({"ok":true}),
    )
}

use crate::settings::get_avatar as avatar;

async fn admin_me(State(s): State<App>, h: HeaderMap) -> Api {
    s.admin(&h).await?;
    let ok = s.emby("GET", "/emby/System/Info", None).await.is_ok();
    Ok(Json(
        json!({"role":"admin","username":admin_name(&s).await?,"emby":ok,"avatar":avatar(&s,0).await?}),
    ))
}

async fn me(State(s): State<App>, h: HeaderMap) -> Api {
    let Some(session) = s.session(&h).await? else {
        return Ok(Json(json!({"loggedIn":false})));
    };
    if session["role"] == "admin" {
        return Ok(Json(
            json!({"loggedIn":true,"role":"admin","name":"管理员","avatar":avatar(&s,0).await?}),
        ));
    }
    let id = session["user_id"].as_i64().unwrap_or_default();
    let name = sqlx::query_scalar::<_, String>("SELECT name FROM panel_users WHERE id=?")
        .bind(id)
        .fetch_optional(&s.db)
        .await?;
    let image = if name.is_some() && id != 0 {
        avatar(&s, id).await?
    } else {
        Value::Null
    };
    Ok(Json(
        json!({"loggedIn":true,"role":"member","name":name.unwrap_or_default(),"avatar":image}),
    ))
}

async fn login(
    State(s): State<App>,
    axum::Extension(ClientIp(ip)): axum::Extension<ClientIp>,
    h: HeaderMap,
    Json(b): Json<Value>,
) -> Api<Response> {
    let invalid = || err(400, "请输入密码");
    let username = match b.get("username") {
        None => "",
        Some(Value::String(v)) if v.encode_utf16().count() <= 64 => v.trim(),
        _ => return Err(invalid()),
    };
    let password = b["password"]
        .as_str()
        .filter(|v| !v.is_empty())
        .ok_or_else(invalid)?;
    let stored = s.setting("admin_password_hash").await?.unwrap_or_default();
    let legacy = var("ADMIN_PASSWORD").unwrap_or_default();
    if stored.is_empty() && legacy.is_empty() {
        return Err(err(
            409,
            "面板还没有初始化，请打开首页完成初始化（管理员账号 + Emby 连接）",
        ));
    }
    if username.to_lowercase() == admin_name(&s).await?.to_lowercase() {
        let valid = if stored.is_empty() {
            bool::from(password.as_bytes().ct_eq(legacy.as_bytes()))
        } else {
            verify(password, &stored).await?
        };
        if valid {
            let cookie = s.create_session(&h, &ip, None).await?;
            s.audit("admin", "admin.login", &ip, Value::Null).await?;
            return with_cookie(cookie, json!({"ok":true,"role":"admin","name":"管理员"}));
        }
        if !username.is_empty() {
            return Err(err(401, "密码不对"));
        }
    }
    if username.is_empty() {
        return Err(err(400, "请输入用户名和密码"));
    }
    let unavailable = || err(502, "Emby 暂时无法连接，请稍后再试");
    let res = s
        .emby(
            "POST",
            "/emby/Users/AuthenticateByName",
            Some(json!({"Username":username,"Pw":password})),
        )
        .await
        .map_err(|e| match e.status {
            401 | 403 => err(401, "用户名或密码错误"),
            _ => unavailable(),
        })?;
    let emby_id = res["User"]["Id"].as_str().ok_or_else(unavailable)?;
    let row =
        sqlx::query("SELECT id,name,disabled,expires_at FROM panel_users WHERE emby_user_id=?")
            .bind(emby_id)
            .fetch_optional(&s.db)
            .await?
            .as_ref()
            .map(row_json)
            .ok_or_else(|| err(403, "该账号还没有面板权限，请联系管理员"))?;
    if disabled(&row) {
        return Err(err(403, "账号已停用，请联系管理员"));
    }
    if expiry(&row).is_some_and(|t| t < now()) {
        return Err(err(403, "账号已到期，请联系管理员续期"));
    }
    let id = row["id"].as_i64().ok_or_else(unavailable)?;
    let name = row["name"].as_str().unwrap_or_default();
    if !s.preview {
        sqlx::query("UPDATE panel_users SET last_seen_at=? WHERE id=?")
            .bind(Utc::now().to_rfc3339_opts(SecondsFormat::Millis, true))
            .bind(id)
            .execute(&s.db)
            .await?;
    }
    let cookie = s.create_session(&h, &ip, Some(id)).await?;
    s.audit(name, "member.login", &ip, Value::Null).await?;
    with_cookie(cookie, json!({"ok":true,"role":"member","name":name}))
}

async fn status(State(s): State<App>) -> Api {
    if initialized(&s).await? {
        return Ok(Json(json!({"needsSetup":false})));
    }
    Ok(Json(
        json!({"needsSetup":true,"adminUser":"","emby":{"baseUrl":s.emby_url().await?,"apiKeySet":!s.emby_key().await?.is_empty()}}),
    ))
}

fn field<'a>(body: &'a Value, name: &str, optional: bool) -> Api<&'a str> {
    match body.get(name) {
        Some(Value::String(v)) => Ok(v),
        None if optional => Ok(""),
        None => Err(err(400, "Required")),
        Some(v) => {
            let ty = match v {
                Value::Null => "null",
                Value::Array(_) => "array",
                Value::Bool(_) => "boolean",
                Value::Number(_) => "number",
                _ => "object",
            };
            Err(err(400, format!("Expected string, received {ty}")))
        }
    }
}

fn connection(body: &Value) -> Api<(&str, &str)> {
    if !body.is_object() && !body.is_null() {
        return Err(err(400, "参数不合法"));
    }
    let url = field(body, "baseUrl", true)?.trim();
    if body.get("baseUrl").is_some() {
        if url.is_empty() {
            return Err(err(400, "String must contain at least 1 character(s)"));
        }
        if url.encode_utf16().count() > 300 {
            return Err(err(400, "String must contain at most 300 character(s)"));
        }
        let lower = url.to_ascii_lowercase();
        if !lower.starts_with("http://") && !lower.starts_with("https://") {
            return Err(err(400, "地址需要以 http:// 或 https:// 开头"));
        }
    }
    let key = field(body, "apiKey", true)?.trim();
    if key.encode_utf16().count() > 300 {
        return Err(err(400, "String must contain at most 300 character(s)"));
    }
    Ok((url.trim_end_matches('/'), key))
}

async fn probe(s: &App, base: &str, key: &str) -> Result<Value, String> {
    let unreachable = |_| "连不上这个地址，请检查域名、端口和反向代理".to_owned();
    let res = s
        .http
        .get(format!("{base}/emby/System/Info"))
        .header("X-Emby-Token", key)
        .header("X-Emby-Client", "EmbyPanel")
        .header("X-Emby-Client-Version", "1.0.0")
        .header("X-Emby-Device-Name", "EmbyPanel")
        .header("Accept", "application/json")
        .timeout(Duration::from_secs(8))
        .send()
        .await
        .map_err(unreachable)?;
    let code = res.status();
    let text = res.text().await.map_err(unreachable)?;
    if !code.is_success() {
        return Err(match code.as_u16() {
            401 | 403 => "Emby 拒绝了这次请求，API Key 可能不对".into(),
            404 => "这个地址上没有 Emby 接口（404）".into(),
            n => format!(
                "Emby 返回 {n}：{}",
                text.chars().take(120).collect::<String>()
            ),
        });
    }
    serde_json::from_str(&text).map_err(|_| "Emby 返回的服务器信息无效".into())
}

async fn check_setup(s: &App, conflict: &str) -> Api<()> {
    if s.preview {
        return Err(err(405, "本地预览为只读，不能修改真实数据"));
    }
    if initialized(s).await? {
        return Err(err(409, conflict));
    }
    Ok(())
}

async fn test_setup(State(s): State<App>, body: Option<Json<Value>>) -> Api {
    check_setup(&s, "面板已经初始化过了，Emby 连接请到「设置」页改").await?;
    let Json(b) = body.unwrap_or(Json(Value::Null));
    let (base, key) = connection(&b)?;
    let base = if base.is_empty() {
        s.emby_url().await?
    } else {
        base.to_owned()
    };
    let key = if key.is_empty() {
        s.emby_key().await?
    } else {
        key.to_owned()
    };
    if key.is_empty() {
        return Err(err(400, "还没有 API Key，先在 Emby 后台生成一个"));
    }
    let info = probe(&s, &base, &key).await.map_err(|msg| err(502, msg))?;
    let mut result = json!({"ok":true,"baseUrl":base});
    for (src, dst) in [
        ("ServerName", "name"),
        ("Version", "version"),
        ("OperatingSystem", "os"),
    ] {
        if let Some(value) = info.get(src) {
            result[dst] = value.clone();
        }
    }
    Ok(Json(result))
}

async fn setup(
    State(s): State<App>,
    axum::Extension(ClientIp(ip)): axum::Extension<ClientIp>,
    h: HeaderMap,
    body: Option<Json<Value>>,
) -> Api<Response> {
    const CONFLICT: &str = "面板已经初始化过了，直接登录即可";
    check_setup(&s, CONFLICT).await?;
    let Json(b) = body.unwrap_or(Json(Value::Null));
    let name = field(&b, "username", false)?.trim();
    match name.encode_utf16().count() {
        0..=1 => return Err(err(400, "管理员账号至少 2 个字符")),
        33.. => return Err(err(400, "管理员账号最多 32 个字符")),
        _ => (),
    }
    let password = field(&b, "password", false)?;
    match password.encode_utf16().count() {
        0..=7 => return Err(err(400, "密码至少 8 位")),
        129.. => return Err(err(400, "密码最多 128 位")),
        _ => (),
    }
    let (base, key) = connection(&b)?;
    let stored = hash(password).await?;
    // Claim initialization and persist all settings atomically, even across processes.
    let mut tx = s.db.begin().await?;
    let claim = sqlx::query("INSERT INTO settings(key,value) VALUES('admin_password_hash',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value WHERE COALESCE(settings.value,'')=''")
        .bind(stored).execute(&mut *tx).await?;
    if claim.rows_affected() == 0 {
        return Err(err(409, CONFLICT));
    }
    for (k, v) in [
        ("admin_user", name),
        ("emby_base_url", base),
        ("emby_api_key", key),
    ] {
        if !v.is_empty() {
            sqlx::query("INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value")
                .bind(k).bind(v).execute(&mut *tx).await?;
        }
    }
    tx.commit().await?;
    s.audit(
        "admin",
        "panel.setup",
        &ip,
        json!({"baseUrl":(!base.is_empty()).then_some(base),"keySet":!key.is_empty()}),
    )
    .await?;
    let cookie = s.create_session(&h, &ip, None).await?;
    let key = s.emby_key().await?;
    let (connected, detail) = if base.is_empty() || key.is_empty() {
        (
            false,
            "还没填 Emby 连接信息，登录后到「设置」页补上".to_owned(),
        )
    } else {
        match probe(&s, base, &key).await {
            Ok(info) => (
                true,
                format!(
                    "{} · {}",
                    info["ServerName"].as_str().unwrap_or("undefined"),
                    info["Version"].as_str().unwrap_or("undefined")
                ),
            ),
            Err(msg) => (false, msg),
        }
    };
    with_cookie(
        cookie,
        json!({"ok":true,"connected":connected,"detail":detail}),
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    #[tokio::test]
    async fn node_scrypt_compatibility() {
        let stored = "scrypt$00000000000000000000000000000000$cfcabe307e4915c489bf257e6f5c9b3328406c0f8d4a6ef4ad4f78b72f659443b7bdefbc0bd4424624dedc1d81a978b7213c9333ac75172cfc041b3557aa4233";
        assert!(matches!(verify("example password", stored).await, Ok(true)));
        assert!(matches!(verify("wrong", stored).await, Ok(false)));
        assert!(matches!(
            verify("example password", "scrypt$$").await,
            Ok(false)
        ));
    }
}
