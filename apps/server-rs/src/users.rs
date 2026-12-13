use crate::*;
use axum::{extract::ConnectInfo, http::StatusCode, Extension};
use std::{
    collections::HashMap,
    net::SocketAddr,
    sync::{Arc, Mutex},
};

type Attempts = Arc<Mutex<HashMap<String, (i64, u32)>>>;

pub fn routes() -> Router<App> {
    Router::new()
        .route("/api/admin/users", get(users))
        .route("/api/admin/users/{id}/disabled", post(disabled))
        .route("/api/admin/users/{id}/password", post(password))
        .route("/api/admin/users/{id}/expires", post(expires))
        .route("/api/admin/users/{id}", delete(remove_user))
        .route("/api/admin/invites", get(invites).post(create_invite))
        .route("/api/admin/invites/{id}/revoke", post(revoke))
        .route("/api/admin/invites/{id}", delete(remove_invite))
        .route("/api/invites/{code}", get(check_invite))
        .route("/api/admin/overview", get(overview))
        .route(
            "/api/register",
            post(register).layer(Extension(Attempts::default())),
        )
}

fn iso(days: i64) -> String {
    (chrono::Utc::now() + chrono::Duration::days(days))
        .to_rfc3339_opts(chrono::SecondsFormat::Millis, true)
}

fn expired(value: &Value) -> bool {
    value
        .as_str()
        .and_then(|v| chrono::DateTime::parse_from_rfc3339(v).ok())
        .is_some_and(|dt| dt.timestamp_millis() < now())
}

fn text(v: &Value) -> &str {
    v.as_str().unwrap_or_default()
}
fn trimmed(v: &Value) -> Option<&str> {
    v.as_str().map(str::trim).filter(|v| !v.is_empty())
}
fn invalid() -> Error {
    err(400, "参数不合法")
}
fn number(v: &Value, max: i64) -> Api<i64> {
    v.as_f64()
        .filter(|n| n.fract() == 0.0 && *n >= 1.0 && *n <= max as f64)
        .map(|n| n as i64)
        .ok_or_else(invalid)
}

async fn emby_users(s: &App) -> Api<Vec<Value>> {
    match s.emby("GET", "/emby/Users", None).await? {
        Value::Array(list) => Ok(list),
        _ => Err(err(502, "无法读取 Emby 用户列表")),
    }
}

async fn sessions(s: &App) -> Vec<Value> {
    match s.emby("GET", "/emby/Sessions", None).await {
        Ok(Value::Array(list)) => list,
        _ => vec![],
    }
}

async fn target(s: &App, id: &str, admin_error: Option<&str>) -> Api<String> {
    let u = emby_users(s)
        .await?
        .into_iter()
        .find(|u| u["Id"] == id)
        .ok_or_else(|| err(404, "用户不存在"))?;
    if let Some(msg) = admin_error.filter(|_| u["Policy"]["IsAdministrator"] == true) {
        return Err(err(400, msg));
    }
    Ok(text(&u["Name"]).to_owned())
}

fn user_path(id: &str) -> String {
    format!("/emby/Users/{}", urlencoding::encode(id))
}
async fn policy(s: &App, id: &str) -> Api<Value> {
    let mut user = s.emby("GET", &user_path(id), None).await?;
    Ok(if user["Policy"].is_object() {
        user["Policy"].take()
    } else {
        json!({})
    })
}
async fn set_policy(s: &App, id: &str, p: Value) -> Api<()> {
    s.emby("POST", &format!("{}/Policy", user_path(id)), Some(p))
        .await?;
    Ok(())
}
async fn set_password(s: &App, id: &str, pw: &str) -> Api<()> {
    s.emby(
        "POST",
        &format!("{}/Password", user_path(id)),
        Some(json!({"Id":id,"CurrentPw":"","NewPw":pw})),
    )
    .await?;
    Ok(())
}

async fn users(State(s): State<App>, h: HeaderMap) -> Api {
    s.admin(&h).await?;
    list_users(&s)
        .await
        .map_err(|_| err(502, "无法读取 Emby 用户列表"))
}

async fn list_users(s: &App) -> Api {
    // Bound cleanup to rows that existed before the upstream snapshot was requested.
    let last: i64 = if s.preview {
        0
    } else {
        sqlx::query_scalar("SELECT COALESCE(MAX(id),0) FROM panel_users")
            .fetch_one(&s.db)
            .await?
    };
    let (users, sessions) = tokio::join!(emby_users(s), sessions(s));
    let users = users?;
    if !s.preview && !users.is_empty() {
        let mut tx = s.db.begin().await?;
        let mut ids = Vec::new();
        for u in &users {
            let id = trimmed(&u["Id"]).ok_or_else(invalid)?;
            ids.push(id);
            if u["Policy"]["IsAdministrator"] != true {
                sqlx::query("INSERT INTO panel_users(emby_user_id,name,role) VALUES(?,?,'member') ON CONFLICT(emby_user_id) DO UPDATE SET name=excluded.name WHERE name<>excluded.name")
                    .bind(id).bind(text(&u["Name"])).execute(&mut *tx).await?;
            }
        }
        sqlx::query("DELETE FROM panel_users WHERE id<=? AND emby_user_id IS NOT NULL AND emby_user_id NOT IN (SELECT value FROM json_each(?))")
            .bind(last).bind(serde_json::to_string(&ids)?).execute(&mut *tx).await?;
        tx.commit().await?;
    }
    let rows = sqlx::query("SELECT p.*,a.preset,a.image_id FROM panel_users p LEFT JOIN panel_avatars a ON a.owner_id=p.id WHERE p.emby_user_id IS NOT NULL").fetch_all(&s.db).await?;
    let mut panel: HashMap<String, Value> = rows
        .iter()
        .map(|r| (r.get("emby_user_id"), row_json(r)))
        .collect();
    let mut playing = HashMap::new();
    for item in &sessions {
        if !item["NowPlayingItem"].is_null() {
            playing.insert(text(&item["UserId"]), text(&item["NowPlayingItem"]["Name"]));
        }
    }
    let mut out = Vec::new();
    for u in users {
        let id = text(&u["Id"]);
        let row = panel.remove(id).unwrap_or_default();
        let avatar = if let Some(p) = trimmed(&row["preset"]) {
            json!({"src":format!("/avatars/{p}.svg"),"preset":p})
        } else if let Some(img) = trimmed(&row["image_id"]) {
            json!({"src":format!("/api/avatars/{img}"),"preset":null})
        } else {
            Value::Null
        };
        let active = playing.get(id).filter(|n| !n.is_empty());
        let admin = u["Policy"]["IsAdministrator"] == true;
        out.push(json!({
            "id":id,"name":u["Name"],"avatar":avatar,"role":if admin {"admin"} else {"member"},"isAdmin":admin,
            "disabled":u["Policy"]["IsDisabled"] == true,"hasPassword":u["HasPassword"] == true,
            "expiresAt":row["expires_at"],"expired":expired(&row["expires_at"]),
            "createdAt":row["created_at"].as_str().or(u["DateCreated"].as_str()),
            "lastSeenAt":row["last_seen_at"].as_str().or(u["LastActivityDate"].as_str()),"lastLogin":u["LastLoginDate"],
            "inviteCode":row["invite_code"],"inviteNote":trimmed(&row["invite_note"]),"online":active.is_some(),"nowPlaying":active
        }));
    }
    out.sort_by_cached_key(|u| {
        (
            u["isAdmin"] != true,
            u["online"] != true,
            text(&u["name"]).to_lowercase(),
        )
    });
    Ok(Json(Value::Array(out)))
}

async fn disabled(
    State(s): State<App>,
    h: HeaderMap,
    Path(id): Path<String>,
    Json(b): Json<Value>,
) -> Api {
    s.admin(&h).await?;
    let flag = b["disabled"].as_bool().ok_or_else(invalid)?;
    let name = target(&s, &id, Some("不能停用管理员账号")).await?;
    async {
        let mut p = policy(&s, &id).await?;
        p["IsDisabled"] = json!(flag);
        set_policy(&s, &id, p).await?;
        sqlx::query("UPDATE panel_users SET disabled=? WHERE emby_user_id=?")
            .bind(flag)
            .bind(&id)
            .execute(&s.db)
            .await?;
        for session in sessions(&s).await {
            if session["UserId"] == id {
                let sid = urlencoding::encode(text(&session["Id"]));
                let _ = s
                    .emby("POST", &format!("/emby/Sessions/{sid}/Logout"), None)
                    .await;
            }
        }
        s.audit(
            "admin",
            if flag { "user.disable" } else { "user.enable" },
            &name,
            Value::Null,
        )
        .await
    }
    .await
    .map_err(|_| err(502, "操作失败，Emby 未响应"))?;
    Ok(Json(json!({"ok":true})))
}

async fn password(
    State(s): State<App>,
    h: HeaderMap,
    Path(id): Path<String>,
    Json(b): Json<Value>,
) -> Api {
    s.admin(&h).await?;
    let pw = text(&b["password"]);
    if !(6..=64).contains(&pw.encode_utf16().count()) {
        return Err(err(400, "密码至少 6 位"));
    }
    let name = target(&s, &id, None).await?;
    async {
        set_password(&s,&id,pw).await?;
        sqlx::query("DELETE FROM sessions WHERE user_id IN (SELECT id FROM panel_users WHERE emby_user_id=?)").bind(&id).execute(&s.db).await?;
        s.audit("admin","user.password",&name,Value::Null).await
    }.await.map_err(|_| err(502,"修改密码失败"))?;
    Ok(Json(json!({"ok":true})))
}

async fn expires(
    State(s): State<App>,
    h: HeaderMap,
    Path(id): Path<String>,
    Json(b): Json<Value>,
) -> Api {
    s.admin(&h).await?;
    let days = match b.get("days").ok_or_else(invalid)? {
        Value::Null => None,
        v => Some(number(v, 3650)?),
    };
    let name = target(&s, &id, Some("管理员账号不需要到期时间")).await?;
    let at = days.map(iso);
    sqlx::query("INSERT INTO panel_users(emby_user_id,name,role,expires_at) VALUES(?,?,'member',?) ON CONFLICT(emby_user_id) DO UPDATE SET expires_at=excluded.expires_at")
        .bind(id).bind(&name).bind(&at).execute(&s.db).await?;
    s.audit(
        "admin",
        "user.expires",
        &name,
        json!({"days":days,"expiresAt":at}),
    )
    .await?;
    Ok(Json(json!({"ok":true,"expiresAt":at})))
}

async fn remove_user(State(s): State<App>, h: HeaderMap, Path(id): Path<String>) -> Api {
    s.admin(&h).await?;
    let name = target(&s, &id, Some("不能删除管理员账号")).await?;
    async {
        s.emby("DELETE", &user_path(&id), None).await?;
        sqlx::query("DELETE FROM panel_users WHERE emby_user_id=?")
            .bind(&id)
            .execute(&s.db)
            .await?;
        s.audit("admin", "user.delete", &name, Value::Null).await
    }
    .await
    .map_err(|_| err(502, "删除失败，Emby 未响应"))?;
    Ok(Json(json!({"ok":true})))
}

pub async fn sweep(s: &App) -> Api<()> {
    if s.preview {
        return Ok(());
    }
    let rows = sqlx::query(
        "SELECT * FROM panel_users WHERE expires_at IS NOT NULL AND expires_at < ? AND disabled=0",
    )
    .bind(iso(0))
    .fetch_all(&s.db)
    .await?;
    for row in rows {
        let Some(id) = row
            .get::<Option<&str>, _>("emby_user_id")
            .filter(|v| !v.is_empty())
        else {
            continue;
        };
        let name: &str = row.get("name");
        let result: Api<()> = async {
            let mut p = policy(s, id).await?;
            if p["IsAdministrator"] == true {
                return Ok(());
            }
            p["IsDisabled"] = json!(true);
            set_policy(s, id, p).await?;
            sqlx::query("UPDATE panel_users SET disabled=1 WHERE id=?")
                .bind(row.get::<i64, _>("id"))
                .execute(&s.db)
                .await?;
            s.audit(
                "system",
                "user.expired",
                name,
                json!({"expiresAt":row.get::<&str,_>("expires_at")}),
            )
            .await
        }
        .await;
        if let Err(e) = result {
            s.audit(
                "system",
                "user.expired.failed",
                name,
                json!({"error":e.message.chars().take(200).collect::<String>()}),
            )
            .await?;
        }
    }
    Ok(())
}

fn first<'a>(h: &'a HeaderMap, key: &str) -> Option<&'a str> {
    h.get(key)?
        .to_str()
        .ok()?
        .split(',')
        .next()
        .map(str::trim)
        .filter(|s| !s.is_empty())
}
fn origin(h: &HeaderMap) -> String {
    if let Some(host) = first(h, "x-forwarded-host").or_else(|| first(h, "host")) {
        format!(
            "{}://{host}",
            first(h, "x-forwarded-proto").unwrap_or("http")
        )
    } else {
        std::env::var("PANEL_PUBLIC_URL")
            .ok()
            .filter(|v| !v.is_empty())
            .unwrap_or_else(|| "http://127.0.0.1:8989".into())
            .trim_end_matches('/')
            .to_string()
    }
}
fn invite_state(r: &Value) -> &'static str {
    if !text(&r["revoked_at"]).is_empty() {
        "revoked"
    } else if expired(&r["expires_at"]) {
        "expired"
    } else if r["used_count"].as_i64() >= r["max_uses"].as_i64() {
        "used_up"
    } else {
        "available"
    }
}
fn describe(mut r: Value, origin: &str) -> Value {
    r["state"] = json!(invite_state(&r));
    r["url"] = json!(format!("{origin}/join/{}", text(&r["code"])));
    r
}
async fn invites(State(s): State<App>, h: HeaderMap) -> Api {
    s.admin(&h).await?;
    let origin = origin(&h);
    let rows = sqlx::query("SELECT * FROM invites ORDER BY id DESC LIMIT 200")
        .fetch_all(&s.db)
        .await?;
    Ok(Json(Value::Array(
        rows.iter()
            .map(|r| describe(row_json(r), &origin))
            .collect(),
    )))
}

fn kind(v: &Value) -> &'static str {
    match v {
        Value::Null => "null",
        Value::Array(_) => "array",
        Value::Bool(_) => "boolean",
        Value::Number(_) => "number",
        Value::String(_) => "string",
        Value::Object(_) => "object",
    }
}
fn type_issue(path: Value, expected: &str, received: &str) -> Value {
    json!({"code":"invalid_type","expected":expected,"received":received,"path":path,"message":format!("Expected {expected}, received {received}")})
}
fn invite_issues(b: &Value) -> Vec<Value> {
    let mut issues = vec![];
    if b.is_null() {
        return issues;
    }
    if !b.is_object() {
        return vec![type_issue(json!([]), "object", kind(b))];
    }
    if let Some(note) = b.get("note") {
        if !note.is_string() {
            issues.push(type_issue(json!(["note"]), "string", kind(note)));
        } else if text(note).trim().encode_utf16().count() > 120 {
            issues.push(json!({"code":"too_big","maximum":120,"type":"string","inclusive":true,"exact":false,"path":["note"],"message":"String must contain at most 120 character(s)"}));
        }
    }
    for (key, max) in [("maxUses", 50), ("expiresInDays", 365)] {
        let Some(v) = b.get(key) else { continue };
        let Some(n) = v.as_f64() else {
            issues.push(type_issue(json!([key]), "number", kind(v)));
            continue;
        };
        if n.fract() != 0.0 {
            issues.push(type_issue(json!([key]), "integer", "float"));
        }
        if n < 1.0 {
            issues.push(json!({"code":"too_small","minimum":1,"type":"number","inclusive":true,"exact":false,"path":[key],"message":"Number must be greater than or equal to 1"}));
        } else if n > max as f64 {
            issues.push(json!({"code":"too_big","maximum":max,"type":"number","inclusive":true,"exact":false,"path":[key],"message":format!("Number must be less than or equal to {max}")}));
        }
    }
    issues
}
async fn create_invite(
    State(s): State<App>,
    h: HeaderMap,
    body: Option<Json<Value>>,
) -> Api<Response> {
    s.admin(&h).await?;
    let b = body.map(|Json(v)| v).unwrap_or_default();
    let issues = invite_issues(&b);
    if !issues.is_empty() {
        return Ok((
            StatusCode::BAD_REQUEST,
            Json(json!({"error":"参数不合法","detail":issues})),
        )
            .into_response());
    }
    let max = b["maxUses"].as_f64().unwrap_or(1.0) as i64;
    let days = b["expiresInDays"].as_f64().unwrap_or(7.0) as i64;
    const ALPHABET: &[u8] = b"ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
    for _ in 0..6 {
        let code: String = rand::random::<[u8; 8]>()
            .iter()
            .map(|&n| ALPHABET[n as usize % ALPHABET.len()] as char)
            .collect();
        let row = sqlx::query("INSERT INTO invites(code,max_uses,expires_at,note) VALUES(?,?,?,?) ON CONFLICT(code) DO NOTHING RETURNING *")
            .bind(&code).bind(max).bind(iso(days)).bind(trimmed(&b["note"])).fetch_optional(&s.db).await?;
        if let Some(row) = row {
            s.audit(
                "admin",
                "invite.create",
                &code,
                json!({"maxUses":max,"expiresInDays":days}),
            )
            .await?;
            return Ok(Json(describe(row_json(&row), &origin(&h))).into_response());
        }
    }
    Err(err(500, "创建邀请码失败"))
}

fn missing() -> Error {
    err(404, "邀请码不存在")
}
async fn revoke(State(s): State<App>, h: HeaderMap, Path(id): Path<String>) -> Api {
    s.admin(&h).await?;
    let code: String =
        sqlx::query_scalar("UPDATE invites SET revoked_at=? WHERE id=? RETURNING code")
            .bind(iso(0))
            .bind(id.trim().parse::<f64>().map_err(|_| missing())?)
            .fetch_optional(&s.db)
            .await?
            .ok_or_else(missing)?;
    s.audit("admin", "invite.revoke", &code, Value::Null)
        .await?;
    Ok(Json(json!({"ok":true})))
}
async fn remove_invite(State(s): State<App>, h: HeaderMap, Path(id): Path<String>) -> Api {
    s.admin(&h).await?;
    let id = id
        .trim()
        .parse::<f64>()
        .ok()
        .filter(|n| *n > 0.0 && n.fract() == 0.0)
        .ok_or_else(|| err(400, "邀请码不合法"))?;
    let code: String = sqlx::query_scalar("DELETE FROM invites WHERE id=? RETURNING code")
        .bind(id)
        .fetch_optional(&s.db)
        .await?
        .ok_or_else(missing)?;
    s.audit(
        "admin",
        "invite.delete",
        &id.to_string(),
        json!({"code":code}),
    )
    .await?;
    Ok(Json(json!({"ok":true})))
}
async fn available(s: &App, code: &str) -> Api<Value> {
    let row = sqlx::query("SELECT * FROM invites WHERE code=?")
        .bind(code.to_uppercase())
        .fetch_optional(&s.db)
        .await?
        .ok_or_else(missing)?;
    let r = row_json(&row);
    match invite_state(&r) {
        "available" => Ok(r),
        "expired" => Err(err(410, "邀请码已过期")),
        "revoked" => Err(err(410, "邀请码已作废")),
        _ => Err(err(410, "邀请码已被用完")),
    }
}
async fn check_invite(State(s): State<App>, Path(code): Path<String>) -> Api<Response> {
    match available(&s,&code).await {
        Ok(r) => Ok(Json(json!({"valid":true,"remaining":r["max_uses"].as_i64().unwrap_or_default()-r["used_count"].as_i64().unwrap_or_default(),"expiresAt":r["expires_at"]})).into_response()),
        Err(e) if matches!(e.status,404|410) => Ok((if e.status == 404 {StatusCode::NOT_FOUND} else {StatusCode::GONE}, Json(json!({"valid":false,"reason":e.message}))).into_response()),
        Err(e) => Err(e),
    }
}
async fn overview(State(s): State<App>, h: HeaderMap) -> Api {
    s.admin(&h).await?;
    let (info, sessions) = tokio::join!(s.emby("GET", "/emby/System/Info", None), sessions(&s));
    let server = info
        .ok()
        .filter(Value::is_object)
        .map(|v| json!({"name":v["ServerName"],"version":v["Version"],"os":v["OperatingSystem"]}));
    let totals: (i64, i64) =
        sqlx::query_as("SELECT (SELECT COUNT(*) FROM panel_users),(SELECT COUNT(*) FROM invites)")
            .fetch_one(&s.db)
            .await?;
    Ok(Json(
        json!({"online":server.is_some(),"server":server,"activeSessions":sessions.iter().filter(|v| !v["NowPlayingItem"].is_null()).count(),"totalSessions":sessions.len(),"totalUsers":totals.0,"totalInvites":totals.1}),
    ))
}

fn build_policy(mut base: Value, template: &Value) -> Value {
    for key in [
        "EnableMediaPlayback",
        "EnableAudioPlaybackTranscoding",
        "EnableVideoPlaybackTranscoding",
        "EnablePlaybackRemuxing",
        "EnableContentDownloading",
        "EnableSyncTranscoding",
        "EnableRemoteAccess",
        "EnableLiveTvAccess",
        "EnableLiveTvManagement",
        "BlockedTags",
        "BlockUnratedItems",
        "AllowedTags",
        "EnableAllChannels",
        "EnableSharedDeviceControl",
    ] {
        if let Some(v) = template.get(key) {
            base[key] = v.clone();
        }
    }
    base["IsAdministrator"] = json!(false);
    base["IsDisabled"] = json!(false);
    base["IsHidden"] = json!(false);
    base["EnableAllFolders"] = json!(true);
    base["EnabledFolders"] = json!([]);
    base["EnableAllDevices"] = json!(true);
    base
}

async fn template_policy(s: &App) -> Api<Value> {
    use std::hash::{DefaultHasher, Hash, Hasher};
    static CACHE: Mutex<Option<(u64, i64, Value)>> = Mutex::new(None);
    let wanted = std::env::var("EMBY_TEMPLATE_USER")
        .unwrap_or_default()
        .trim()
        .to_lowercase();
    let mut hash = DefaultHasher::new();
    (s.emby_url().await?, s.emby_key().await?, &wanted).hash(&mut hash);
    let key = hash.finish();
    if let Some((_, _, p)) = CACHE
        .lock()
        .unwrap()
        .as_ref()
        .filter(|(k, t, _)| *k == key && now() - *t < 60_000)
    {
        return Ok(p.clone());
    }
    let users = emby_users(s).await?;
    let picked = users
        .iter()
        .find(|u| !wanted.is_empty() && text(&u["Name"]).to_lowercase() == wanted)
        .or_else(|| {
            users
                .iter()
                .find(|u| u["Policy"]["IsAdministrator"] != true)
        })
        .ok_or_else(|| err(502, "没有可用的模板用户，请设置 EMBY_TEMPLATE_USER"))?;
    let p = policy(s, text(&picked["Id"])).await?;
    *CACHE.lock().unwrap() = Some((key, now(), p.clone()));
    Ok(p)
}

fn field<'a>(b: &'a Value, key: &str, min: usize, max: usize) -> Api<&'a str> {
    let v = b.get(key).ok_or_else(|| err(400, "Required"))?;
    let value = v
        .as_str()
        .ok_or_else(|| err(400, format!("Expected string, received {}", kind(v))))?;
    let len = value.encode_utf16().count();
    if len < min {
        return Err(err(
            400,
            format!("String must contain at least {min} character(s)"),
        ));
    }
    if len > max {
        return Err(err(
            400,
            format!("String must contain at most {max} character(s)"),
        ));
    }
    Ok(value)
}

fn retry_after(attempts: &Attempts, ip: &str) -> Option<i64> {
    let t = now();
    let mut entries = attempts.lock().unwrap();
    entries.retain(|_, (until, _)| *until > t);
    let (until, count) = entries.entry(ip.to_owned()).or_insert((t + 3_600_000, 0));
    *count += 1;
    (*count > 30).then_some((*until - t + 999) / 1000)
}

async fn configure(
    s: &App,
    created: &Value,
    username: &str,
    pw: &str,
    invite: &Value,
    ip: &str,
) -> Api<()> {
    let id = text(&created["Id"]);
    set_password(s, id, pw).await?;
    let base = policy(s, id).await?;
    let template = template_policy(s).await?;
    set_policy(s, id, build_policy(base, &template)).await?;

    // Recheck inside the write transaction. Another registration may have taken the last use.
    let mut tx = s.db.begin().await?;
    let updated = sqlx::query("UPDATE invites SET used_count=used_count+1 WHERE id=? AND used_count<max_uses AND revoked_at IS NULL AND (expires_at IS NULL OR expires_at>=?)")
        .bind(invite["id"].as_i64()).bind(iso(0)).execute(&mut *tx).await?;
    if updated.rows_affected() != 1 {
        return Err(err(410, "邀请码不可用"));
    }
    sqlx::query("INSERT INTO panel_users(emby_user_id,name,role,invite_code,invite_note) VALUES(?,?,'member',?,?) ON CONFLICT(emby_user_id) DO UPDATE SET invite_code=excluded.invite_code, invite_note=excluded.invite_note")
        .bind(id).bind(created["Name"].as_str()).bind(text(&invite["code"])).bind(trimmed(&invite["note"])).execute(&mut *tx).await?;
    if !s.preview {
        sqlx::query(
            "INSERT INTO audit_log(actor,action,target,detail) VALUES(?,'register.success',?,?)",
        )
        .bind(username)
        .bind(id)
        .bind(json!({"invite":invite["code"],"ip":ip}).to_string())
        .execute(&mut *tx)
        .await?;
    }
    tx.commit().await?;
    Ok(())
}

async fn register(
    State(s): State<App>,
    h: HeaderMap,
    Extension(attempts): Extension<Attempts>,
    peer: Option<Extension<ConnectInfo<SocketAddr>>>,
    body: Option<Json<Value>>,
) -> Api<Response> {
    let ip = first(&h, "x-forwarded-for")
        .filter(|_| !s.preview)
        .map(str::to_owned)
        .or_else(|| peer.map(|Extension(ConnectInfo(addr))| addr.ip().to_string()))
        .unwrap_or_else(|| "127.0.0.1".into());
    if let Some(wait) = retry_after(&attempts, &ip) {
        let message = format!("操作太频繁，请 {wait} 秒后再试");
        return Ok((
            StatusCode::TOO_MANY_REQUESTS,
            [("retry-after", wait.to_string())],
            Json(json!({"statusCode":429,"error":message,"message":message})),
        )
            .into_response());
    }
    let b = body.map(|Json(v)| v).unwrap_or_default();
    if !b.is_null() && !b.is_object() {
        return Err(err(400, format!("Expected object, received {}", kind(&b))));
    }
    let code = field(&b, "code", 4, 32)?;
    let username = field(&b, "username", 2, 20)?;
    if !username
        .chars()
        .all(|c| c.is_ascii_alphanumeric() || matches!(c, '_' | '-' | '\u{4e00}'..='\u{9fa5}'))
    {
        return Err(err(400, "用户名只能包含字母、数字、下划线、短横线或中文"));
    }
    let pw = field(&b, "password", 6, 64)?;
    let invite = available(&s, code).await?;
    let users = emby_users(&s)
        .await
        .map_err(|_| err(502, "无法连接 Emby 服务器"))?;
    let lower = username.to_lowercase();
    if users
        .iter()
        .any(|u| text(&u["Name"]).to_lowercase() == lower)
    {
        return Err(err(409, "该用户名已被占用"));
    }
    let created = s
        .emby("POST", "/emby/Users/New", Some(json!({"Name":username})))
        .await
        .map_err(|e| {
            err(
                502,
                if e.status == 400 {
                    "用户名不合法或被占用"
                } else {
                    "创建账号失败"
                },
            )
        })?;
    let id = trimmed(&created["Id"]).ok_or_else(|| err(502, "创建账号失败"))?;
    if let Err(e) = configure(&s, &created, username, pw, &invite, &ip).await {
        let _ = s.emby("DELETE", &user_path(id), None).await;
        tracing::error!(status = e.status, "register.failed");
        return Err(err(502, "账号配置失败，已回滚，请重试"));
    }
    Ok(
        Json(json!({"ok":true,"name":created["Name"],"serverUrl":"https://emby.dy250dy.top"}))
            .into_response(),
    )
}
