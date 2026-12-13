use crate::*;
use std::{
    collections::{HashMap, HashSet, VecDeque},
    sync::{
        atomic::{AtomicI64, Ordering},
        LazyLock, Mutex,
    },
    time::Duration,
};
use tokio::sync::{watch, Semaphore};

pub fn routes() -> Router<App> {
    Router::new()
        .route("/api/tmdb/search", get(search))
        .route("/api/tmdb/status", get(ready))
        .route("/api/requests", get(list).post(create))
        .route("/api/requests/{id}", get(detail))
        .route("/api/requests/{id}/support", post(support))
        .route("/api/requests/{id}/nudge", post(nudge))
        .route("/api/admin/requests", get(admin_list))
        .route("/api/admin/requests/{id}/status", post(update))
}

async fn credentials(s: &App) -> Api<(String, String)> {
    let key = s.setting("tmdb_api_key").await?.unwrap_or_default();
    let token = s.setting("tmdb_read_token").await?.unwrap_or_default();
    if !key.trim().is_empty() || !token.trim().is_empty() {
        return Ok((key.trim().into(), token.trim().into()));
    }
    let env = |k| std::env::var(k).unwrap_or_default().trim().to_owned();
    Ok((env("TMDB_API_KEY"), env("TMDB_READ_TOKEN")))
}

pub async fn tmdb_ready(s: &App) -> Api<bool> {
    let (key, token) = credentials(s).await?;
    Ok(!key.is_empty() || !token.is_empty())
}
async fn ready(State(s): State<App>) -> Api {
    Ok(Json(json!({"configured":tmdb_ready(&s).await?})))
}

static PAUSED: AtomicI64 = AtomicI64::new(0);
static HTTP: LazyLock<reqwest::Client> = LazyLock::new(|| {
    reqwest::Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(Duration::from_secs(12))
        .build()
        .expect("TMDB client")
});

async fn read(s: &App, path: &str, params: &[(&str, &str)]) -> Api<Value> {
    let (key, token) = credentials(s).await?;
    if key.is_empty() && token.is_empty() {
        return Err(err(
            503,
            "还没有配置 TMDB 凭据，请管理员在面板「设置 → TMDB」里填 API Key 或 Read Token",
        ));
    }
    let paused = || err(503, "TMDB 暂时限流，请稍后再试");
    if now() < PAUSED.load(Ordering::Relaxed) {
        return Err(paused());
    }
    let base = std::env::var("TMDB_API_BASE")
        .ok()
        .filter(|v| !v.is_empty())
        .unwrap_or_else(|| "https://api.tmdb.org/3/".into());
    let mut req = HTTP
        .get(format!("{}/{path}", base.trim().trim_end_matches('/')))
        .header("Accept", "application/json")
        .query(&[("language", "zh-CN")])
        .query(params);
    req = if token.is_empty() {
        req.query(&[("api_key", key)])
    } else {
        req.bearer_auth(token)
    };
    let res = req
        .send()
        .await
        .map_err(|_| err(503, "无法连接 TMDB，请稍后重试"))?;
    match res.status().as_u16() {
        401 | 403 => Err(err(503, "TMDB 认证失败，请检查面板里的 TMDB 凭据")),
        404 => Ok(Value::Null),
        429 => {
            let seconds = res
                .headers()
                .get("retry-after")
                .and_then(|v| v.to_str().ok())
                .filter(|v| v.bytes().all(|c| c.is_ascii_digit()))
                .and_then(|v| v.parse::<i64>().ok())
                .unwrap_or(30)
                .max(1);
            PAUSED.store(
                now().saturating_add(seconds.saturating_mul(1000)),
                Ordering::Relaxed,
            );
            Err(paused())
        }
        200..=299 => res
            .json()
            .await
            .map_err(|_| err(502, "TMDB 返回的数据无法解析")),
        _ => Err(err(503, "TMDB 暂时未能提供影片信息")),
    }
}

// Share in-flight results (including failures) even if the first caller disconnects.
type SharedResult = Result<Value, (u16, String)>;
#[derive(Default)]
struct Cache {
    entries: VecDeque<(String, i64, Value)>,
    jobs: HashMap<String, watch::Receiver<Option<SharedResult>>>,
}
static CACHE: LazyLock<Mutex<Cache>> = LazyLock::new(Default::default);
static POSTERS: Semaphore = Semaphore::const_new(8);

async fn cached(
    key: String,
    ttl_minutes: i64,
    load: impl std::future::Future<Output = Api<Value>> + Send + 'static,
) -> Api<Value> {
    let artwork = key.starts_with("artwork:");
    let mut rx = {
        let mut cache = CACHE.lock().unwrap();
        if let Some(i) = cache.entries.iter().position(|e| e.0 == key) {
            let entry = cache.entries.remove(i).unwrap();
            if now() - entry.1 < ttl_minutes * 60000 {
                let hit = entry.2.clone();
                cache.entries.push_back(entry);
                return Ok(hit);
            }
        }
        if let Some(job) = cache.jobs.get(&key) {
            job.clone()
        } else {
            let count = cache
                .jobs
                .keys()
                .filter(|k| k.starts_with("artwork:") == artwork)
                .count();
            if count >= if artwork { 80 } else { 16 } {
                return Err(err(503, "TMDB 请求较多，请稍后再试"));
            }
            let (tx, rx) = watch::channel(None);
            cache.jobs.insert(key.clone(), rx.clone());
            tokio::spawn(async move {
                let result = load.await.map_err(|e| (e.status, e.message));
                let mut cache = CACHE.lock().unwrap();
                cache.jobs.remove(&key);
                if let Ok(value) = &result {
                    if cache.entries.len() >= 1000 {
                        cache.entries.pop_front();
                    }
                    cache.entries.push_back((key, now(), value.clone()));
                }
                let _ = tx.send(Some(result));
            });
            rx
        }
    };
    rx.changed().await.map_err(|_| err(502, "TMDB 查询失败"))?;
    let result = rx.borrow().clone().unwrap();
    result.map_err(|(code, msg)| err(code, msg))
}

pub fn parse_movie_key(key: &str) -> Option<(&str, i64)> {
    let (kind, id) = key.split_once(':')?;
    if !matches!(kind, "movie" | "tv")
        || id.starts_with('0')
        || id.len() > 10
        || !id.bytes().all(|b| b.is_ascii_digit())
    {
        return None;
    }
    Some((kind, id.parse().ok()?))
}
fn image(path: &Value, size: &str) -> String {
    static VALID: LazyLock<regex::Regex> =
        LazyLock::new(|| regex::Regex::new(r"(?i-u)^/[a-z0-9_-]+\.(jpg|jpeg|png|webp)$").unwrap());
    path.as_str()
        .filter(|p| VALID.is_match(p))
        .map(|p| format!("https://image.tmdb.org/t/p/{size}{p}"))
        .unwrap_or_default()
}
fn clipped(input: &str, limit: usize) -> String {
    let mut units = 0;
    input
        .trim()
        .chars()
        .take_while(|c| {
            units += c.len_utf16();
            units <= limit
        })
        .collect()
}
fn pick(row: &Value, kind: &str) -> Option<Value> {
    let id = row["id"].as_f64()?;
    if id.fract() != 0.0 || id.abs() > 9007199254740991.0 || row["adult"] == true {
        return None;
    }
    let (title, original, date, category) = match kind {
        "movie" => ("title", "original_title", "release_date", "movie"),
        "tv" => ("name", "original_name", "first_air_date", "series"),
        _ => return None,
    };
    let text = |k: &str| clipped(row[k].as_str().unwrap_or_default(), 320);
    let original = text(original);
    let title = text(title);
    let title = if title.is_empty() { &original } else { &title };
    if title.is_empty() {
        return None;
    }
    static DATE: LazyLock<regex::Regex> =
        LazyLock::new(|| regex::Regex::new(r"^[0-9]{4}-[0-9]{2}-[0-9]{2}$").unwrap());
    let year = row[date]
        .as_str()
        .filter(|d| DATE.is_match(d))
        .and_then(|d| d[..4].parse::<i32>().ok());
    Some(
        json!({"movieKey":format!("{kind}:{}",id as i64),"title":title,"original":if original.is_empty(){title}else{&original},"year":year,"kind":category,"poster":image(&row["poster_path"],"w342")}),
    )
}

async fn lookup(s: &App, key: &str, artwork: bool) -> Api<Value> {
    let (kind, id) = parse_movie_key(key).ok_or_else(|| err(400, "影片编号不合法"))?;
    let kind = kind.to_owned();
    let s = s.clone();
    let (prefix, ttl) = if artwork {
        ("artwork", 360)
    } else {
        ("detail", 15)
    };
    cached(format!("{prefix}:{key}"),ttl,async move {
        let _slot=if artwork {Some(POSTERS.acquire().await.unwrap())}else{None};
        let params:&[(&str,&str)]=if artwork {&[]}else{&[("append_to_response","external_ids")]};
        let row=read(&s,&format!("{kind}/{id}"),params).await?;
        if !row.is_null() && row["id"].as_f64()!=Some(id as f64){return Err(err(502,if artwork {"TMDB 返回的影片编号不匹配"}else{"TMDB 返回的影片编号不匹配，请重新选片"}))}
        if artwork {return Ok(json!({"poster":image(&row["poster_path"],"w342"),"backdrop":image(&row["backdrop_path"],"w780")}))}
        Ok(pick(&row,&kind).unwrap_or_default())
    }).await
}
pub async fn tmdb_artwork(s: &App, key: &str, kind: &str) -> Api<String> {
    Ok(lookup(s, key, true).await?[kind]
        .as_str()
        .unwrap_or_default()
        .to_owned())
}
pub async fn tmdb_resolve(s: &App, key: &str) -> Api<Value> {
    lookup(s, key, false).await
}
pub async fn tmdb_search(s: &App, input: &str) -> Api<Value> {
    let q = clipped(input, 120);
    if q.is_empty() {
        return Err(err(400, "请输入电影或剧集名称"));
    }
    if parse_movie_key(&q).is_some() {
        let movie = tmdb_resolve(s, &q).await?;
        let items = if movie.is_null() { vec![] } else { vec![movie] };
        return Ok(json!({"source":"tmdb","items":items}));
    }
    let s = s.clone();
    cached(format!("search:{}", q.to_lowercase()), 5, async move {
        let data = read(
            &s,
            "search/multi",
            &[("query", &q), ("include_adult", "false"), ("page", "1")],
        )
        .await?;
        let results = data["results"]
            .as_array()
            .ok_or_else(|| err(502, "TMDB 未返回有效的搜索结果"))?;
        let mut seen = HashSet::new();
        let items: Vec<_> = results
            .iter()
            .filter_map(|r| pick(r, r["media_type"].as_str()?))
            .filter(|m| seen.insert(m["movieKey"].as_str().unwrap().to_owned()))
            .take(12)
            .collect();
        Ok(json!({"source":"tmdb","items":items}))
    })
    .await
}

type Params = HashMap<String, String>;
async fn search(State(s): State<App>, h: HeaderMap, Query(p): Query<Params>) -> Api {
    s.member(&h).await?;
    let q = p
        .get("q")
        .filter(|q| (1..=120).contains(&q.encode_utf16().count()))
        .ok_or_else(|| err(400, "请输入片名"))?;
    Ok(Json(tmdb_search(&s, q).await?))
}

struct Actor {
    id: Option<i64>,
    key: String,
    name: String,
}
async fn actor(s: &App, h: &HeaderMap) -> Api<Actor> {
    let user = s.member(h).await?;
    let id = user["id"].as_i64().unwrap_or(0);
    if id == 0 || user["role"] == "admin" {
        return Ok(Actor {
            id: None,
            key: "admin".into(),
            name: "管理员".into(),
        });
    }
    Ok(Actor {
        id: Some(id),
        key: format!("u{id}"),
        name: user["name"].as_str().unwrap_or_default().into(),
    })
}
fn missing() -> Error {
    err(404, "求片不存在")
}
fn request_id(raw: &str) -> Api<i64> {
    raw.trim()
        .parse::<f64>()
        .ok()
        .filter(|n| *n > 0. && n.fract() == 0.)
        .map(|n| n as i64)
        .ok_or_else(missing)
}
fn valid_status(status: &str) -> bool {
    matches!(status, "pending" | "done" | "dropped")
}

const SELECT:&str="SELECT r.id,r.catalog_key AS movieKey,r.title,r.original,r.year,r.kind,r.poster,r.note,r.status,
    r.admin_note AS adminNote,r.version,r.user_name AS requester,r.created_at AS createdAt,r.updated_at AS updatedAt,
    a.preset,a.image_id,
    (SELECT COUNT(*) FROM media_request_supporters WHERE request_id=r.id) AS supporters,
    (SELECT COUNT(*) FROM media_request_nudges WHERE request_id=r.id) AS nudges,
    EXISTS(SELECT 1 FROM media_request_supporters WHERE request_id=r.id AND actor=?1) AS mineSupport,
    (SELECT created_at FROM media_request_nudges WHERE request_id=r.id AND actor=?1) AS nudgedAt,
    COALESCE('u'||r.user_id=?1,0) AS mine
    FROM media_requests r LEFT JOIN panel_avatars a ON a.owner_id=COALESCE(r.user_id,CASE WHEN r.user_name='管理员' THEN 0 END)";
fn shape(row: &sqlx::sqlite::SqliteRow) -> Value {
    let mut value = row_json(row);
    let fields = value.as_object_mut().unwrap();
    let preset = fields.remove("preset").unwrap_or_default();
    let image = fields.remove("image_id").unwrap_or_default();
    value["requesterAvatar"] = if let Some(p) = preset.as_str().filter(|p| !p.is_empty()) {
        json!({"src":format!("/avatars/{p}.svg"),"preset":p})
    } else if let Some(i) = image.as_str().filter(|i| !i.is_empty()) {
        json!({"src":format!("/api/avatars/{i}"),"preset":null})
    } else {
        Value::Null
    };
    for k in ["mine", "mineSupport"] {
        value[k] = Value::Bool(row.get::<i64, _>(k) != 0);
    }
    value
}
async fn one(db: &mut sqlx::SqliteConnection, id: i64, key: &str) -> Api<Value> {
    let row = sqlx::query(&format!("{SELECT} WHERE r.id=?2"))
        .bind(key)
        .bind(id)
        .fetch_optional(db)
        .await?
        .ok_or_else(missing)?;
    Ok(shape(&row))
}
async fn events(db: &mut sqlx::SqliteConnection, id: i64, limit: i64) -> Api<Value> {
    let rows=sqlx::query("SELECT id,kind,status,message,actor,created_at FROM media_request_events WHERE request_id=? ORDER BY id DESC LIMIT ?").bind(id).bind(limit).fetch_all(db).await?;
    Ok(Value::Array(rows.iter().map(row_json).collect()))
}
async fn rows(
    s: &App,
    key: &str,
    admin: bool,
    status: Option<&str>,
    q: Option<&str>,
) -> Api<Vec<Value>> {
    let sql=format!("{SELECT} WHERE (?2 IS NULL OR r.status=?2) AND (?3 IS NULL OR r.title LIKE ?3 OR r.original LIKE ?3 OR r.user_name LIKE ?3)
        ORDER BY CASE r.status WHEN 'pending' THEN 0 WHEN 'done' THEN 1 ELSE 2 END, r.created_at DESC LIMIT ?4");
    let mut db = s.db.acquire().await?;
    let raw = sqlx::query(&sql)
        .bind(key)
        .bind(status)
        .bind(q.filter(|v| !v.is_empty()).map(|v| format!("%{v}%")))
        .bind(if admin { 300 } else { 200 })
        .fetch_all(&mut *db)
        .await?;
    let mut out = Vec::with_capacity(raw.len());
    for r in raw {
        let mut item = shape(&r);
        if admin {
            item["events"] = events(&mut db, r.get("id"), 6).await?;
        }
        out.push(item);
    }
    Ok(out)
}
async fn list(State(s): State<App>, h: HeaderMap) -> Api {
    let m = actor(&s, &h).await?;
    Ok(Json(json!({"rows":rows(&s,&m.key,false,None,None).await?})))
}
async fn detail(State(s): State<App>, h: HeaderMap, Path(raw): Path<String>) -> Api {
    let m = actor(&s, &h).await?;
    let id = request_id(&raw)?;
    let mut db = s.db.acquire().await?;
    let request = one(&mut db, id, &m.key).await?;
    Ok(Json(
        json!({"request":request,"events":events(&mut db,id,40).await?}),
    ))
}
async fn admin_list(State(s): State<App>, h: HeaderMap, Query(p): Query<Params>) -> Api {
    s.admin(&h).await?;
    let status = p.get("status").map(String::as_str);
    let q = p.get("q").map(String::as_str);
    if status.is_some_and(|v| !valid_status(v)) || q.is_some_and(|v| v.encode_utf16().count() > 80)
    {
        return Err(err(500, "服务器内部错误"));
    }
    let items = rows(&s, "admin", true, status, q).await?;
    let counts=sqlx::query("SELECT COUNT(*) FILTER (WHERE status='pending') AS pending, COUNT(*) FILTER (WHERE status='done') AS done, COUNT(*) FILTER (WHERE status='dropped') AS dropped FROM media_requests").fetch_one(&s.db).await?;
    Ok(Json(json!({"rows":items,"counts":row_json(&counts)})))
}

use axum::{extract::ConnectInfo, http::StatusCode, Extension};
type Peer = Option<Extension<ConnectInfo<std::net::SocketAddr>>>;
fn limited(s: &App, h: &HeaderMap, peer: Peer) -> Option<Response> {
    use std::net::IpAddr;
    static LIMITS: LazyLock<Mutex<HashMap<Option<IpAddr>, (i64, u32)>>> =
        LazyLock::new(Default::default);
    let forwarded = if s.preview {
        None
    } else {
        h.get("x-forwarded-for")
            .and_then(|v| v.to_str().ok())
            .and_then(|v| v.split(',').next()?.trim().parse().ok())
    };
    let ip = forwarded.or_else(|| peer.map(|Extension(ConnectInfo(addr))| addr.ip()));
    let mut limits = LIMITS.lock().unwrap();
    let time = now();
    limits.retain(|_, (until, _)| *until > time);
    let (until, count) = limits.entry(ip).or_insert((time + 600000, 0));
    if *count < 60 {
        *count += 1;
        return None;
    }
    let wait = (*until - time + 999) / 1000;
    let msg = format!("操作太频繁，请 {wait} 秒后再试");
    Some(
        (
            StatusCode::TOO_MANY_REQUESTS,
            [("retry-after", wait.to_string())],
            Json(json!({"statusCode":429,"error":msg,"message":msg})),
        )
            .into_response(),
    )
}
fn optional_text<'a>(b: &'a Value, key: &str, max: usize, error: &str) -> Api<Option<&'a str>> {
    match b.get(key) {
        None => Ok(None),
        Some(Value::String(v)) if v.encode_utf16().count() <= max => {
            Ok((!v.is_empty()).then_some(v.as_str()))
        }
        _ => Err(err(400, error)),
    }
}
async fn create(
    State(s): State<App>,
    h: HeaderMap,
    peer: Peer,
    body: Result<Json<Value>, axum::extract::rejection::JsonRejection>,
) -> Api<Response> {
    if let Some(response) = limited(&s, &h, peer) {
        return Ok(response);
    }
    let m = actor(&s, &h).await?;
    let invalid = || err(400, "请选择要求的影片");
    let Json(b) = body.map_err(|_| invalid())?;
    let key = b["movieKey"]
        .as_str()
        .filter(|k| (3..=40).contains(&k.encode_utf16().count()))
        .ok_or_else(invalid)?;
    let note = optional_text(&b, "note", 200, "请选择要求的影片")?;
    let movie = tmdb_resolve(&s, key).await?;
    if movie.is_null() {
        return Err(err(404, "TMDB 上找不到这部片"));
    }
    let year = movie["year"]
        .as_i64()
        .filter(|n| *n != 0)
        .map(|n| n.to_string());
    let mut tx = s.db.begin_with("BEGIN IMMEDIATE").await?;
    let existing: Option<i64> =
        sqlx::query_scalar("SELECT id FROM media_requests WHERE catalog_key=?")
            .bind(key)
            .fetch_optional(&mut *tx)
            .await?;
    let id = if let Some(id) = existing {
        id
    } else {
        sqlx::query("INSERT INTO media_requests (user_id,user_name,title,original,year,catalog_key,kind,poster,note,status,version) VALUES (?,?,?,?,?,?,?,?,?,'pending',1)")
            .bind(m.id).bind(&m.name).bind(movie["title"].as_str()).bind(movie["original"].as_str()).bind(year).bind(key).bind(movie["kind"].as_str()).bind(movie["poster"].as_str()).bind(note).execute(&mut *tx).await?.last_insert_rowid()
    };
    sqlx::query(SUPPORT)
        .bind(id)
        .bind(&m.key)
        .execute(&mut *tx)
        .await?;
    if existing.is_none() {
        sqlx::query("INSERT INTO media_request_events (request_id,kind,status,message,actor) VALUES (?,'create','pending',?,?)").bind(id).bind(note).bind(&m.name).execute(&mut *tx).await?;
    }
    let request = one(&mut tx, id, &m.key).await?;
    tx.commit().await?;
    if existing.is_none() {
        s.audit(
            &m.name,
            "request.create",
            &id.to_string(),
            json!({"movieKey":key,"title":movie["title"]}),
        )
        .await?;
    }
    Ok(Json(json!({"exists":existing.is_some(),"request":request})).into_response())
}
const SUPPORT: &str =
    "INSERT OR IGNORE INTO media_request_supporters (request_id,actor) VALUES (?,?)";
async fn support(State(s): State<App>, h: HeaderMap, Path(id): Path<String>) -> Api {
    react(s, h, id, false).await
}
async fn nudge(State(s): State<App>, h: HeaderMap, Path(id): Path<String>) -> Api {
    react(s, h, id, true).await
}
async fn react(s: App, h: HeaderMap, raw: String, nudge: bool) -> Api {
    let m = actor(&s, &h).await?;
    let id = request_id(&raw)?;
    let mut tx = s.db.begin_with("BEGIN IMMEDIATE").await?;
    let status: String = sqlx::query_scalar("SELECT status FROM media_requests WHERE id=?")
        .bind(id)
        .fetch_optional(&mut *tx)
        .await?
        .ok_or_else(missing)?;
    if status != "pending" {
        return Err(err(
            409,
            if nudge {
                "这条求片已经结束了，不能再催"
            } else {
                "这条求片已经结束了"
            },
        ));
    }
    let sql = if nudge {
        "INSERT OR IGNORE INTO media_request_nudges (request_id,actor,created_at) VALUES (?,?,datetime('now'))"
    } else {
        SUPPORT
    };
    let added = sqlx::query(sql)
        .bind(id)
        .bind(&m.key)
        .execute(&mut *tx)
        .await?
        .rows_affected()
        != 0;
    if added && nudge {
        sqlx::query("INSERT INTO media_request_events (request_id,kind,status,message,actor) VALUES (?,'nudge','pending','催了一下',?)").bind(id).bind(&m.name).execute(&mut *tx).await?;
    }
    let request = one(&mut tx, id, &m.key).await?;
    tx.commit().await?;
    if added {
        s.audit(
            &m.name,
            if nudge {
                "request.nudge"
            } else {
                "request.support"
            },
            &id.to_string(),
            Value::Null,
        )
        .await?;
    }
    Ok(Json(json!({"ok":true,"added":added,"request":request})))
}
async fn update(
    State(s): State<App>,
    h: HeaderMap,
    Path(raw): Path<String>,
    body: Result<Json<Value>, axum::extract::rejection::JsonRejection>,
) -> Api<Response> {
    s.admin(&h).await?;
    let invalid = || err(400, "参数不合法");
    let Json(b) = body.map_err(|_| invalid())?;
    let status = b["status"]
        .as_str()
        .filter(|v| valid_status(v))
        .ok_or_else(invalid)?;
    let message = optional_text(&b, "message", 300, "参数不合法")?;
    let version = b["version"]
        .as_f64()
        .filter(|v| *v >= 0. && v.fract() == 0.)
        .ok_or_else(invalid)?;
    let id = request_id(&raw)?;
    let mut tx = s.db.begin_with("BEGIN IMMEDIATE").await?;
    let old = one(&mut tx, id, "admin").await?;
    if old["version"].as_f64() != Some(version) {
        return Ok((
            StatusCode::CONFLICT,
            Json(json!({"error":"这条求片刚被别处改过，刷新后再试","request":old})),
        )
            .into_response());
    }
    sqlx::query("UPDATE media_requests SET status=?,admin_note=COALESCE(?,admin_note),updated_at=datetime('now'),version=version+1 WHERE id=?").bind(status).bind(message).bind(id).execute(&mut *tx).await?;
    sqlx::query("INSERT INTO media_request_events (request_id,kind,status,message,actor) VALUES (?,'status',?,?,'admin')").bind(id).bind(status).bind(message).execute(&mut *tx).await?;
    let mut request = one(&mut tx, id, "admin").await?;
    request["events"] = events(&mut tx, id, 6).await?;
    tx.commit().await?;
    s.audit(
        "admin",
        "request.status",
        &id.to_string(),
        json!({"from":old["status"],"to":status}),
    )
    .await?;
    Ok(Json(json!({"ok":true,"request":request})).into_response())
}
