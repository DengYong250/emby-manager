use crate::*;
use sqlx::SqliteConnection;
use std::{
    collections::{HashMap, HashSet},
    sync::{LazyLock, Mutex},
    time::Duration,
};

type Params = HashMap<String, String>;
type Metadata = HashMap<String, Value>;
const TICKS: f64 = 10_000_000.;
const NOT_FOUND: &str = "找不到这条观影记录。";

pub fn routes() -> Router<App> {
    Router::new()
        .route("/api/emby/webhook", post(webhook))
        .route("/api/admin/webhook", get(webhook_info))
        .route("/api/admin/webhook/test", get(test_receipt))
        .route("/api/playback/changes", get(playback_changes))
        .route("/api/admin/plays", get(admin_plays))
        .route("/api/me/plays", get(my_plays))
        .route("/api/admin/plays/action", post(admin_action))
        .route("/api/me/plays/action", post(my_action))
        .route("/api/me/plays/mark", post(mark))
}

fn iso(ms: i64) -> String {
    chrono::DateTime::from_timestamp_millis(ms)
        .unwrap()
        .to_rfc3339_opts(chrono::SecondsFormat::Millis, true)
}
fn text(v: &Value) -> Option<&str> {
    v.as_str().filter(|x| !x.is_empty())
}
fn integer(v: &Value) -> Option<i64> {
    v.as_i64()
        .or_else(|| v.as_f64().filter(|x| x.fract() == 0.).map(|x| x as i64))
}
fn secs(v: &Value) -> i64 {
    let n = v
        .as_f64()
        .or_else(|| v.as_str()?.trim().parse().ok())
        .unwrap_or_default();
    if n.is_finite() {
        (n / TICKS).round().max(0.) as i64
    } else {
        0
    }
}
fn provider(item: &Value) -> Option<String> {
    library::tmdb_provider_id(&item["ProviderIds"])
}
fn work_key(kind: &str, item: &Value) -> Option<String> {
    let prefix = match kind {
        "Movie" => "movie",
        "Series" => "tv",
        _ => return None,
    };
    Some(format!("{prefix}:{}", provider(item)?))
}

async fn token(s: &App) -> Api<String> {
    if let Some(t) = s.setting("webhook_token").await?.filter(|x| !x.is_empty()) {
        return Ok(t);
    }
    if s.preview {
        return Err(err(404, "原项目未配置 Webhook 密钥"));
    }
    sqlx::query("INSERT INTO settings(key,value) VALUES ('webhook_token',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value WHERE NULLIF(settings.value,'') IS NULL")
        .bind(hex::encode(rand::random::<[u8;16]>())).execute(&s.db).await?;
    Ok(s.setting("webhook_token").await?.unwrap_or_default())
}
async fn webhook_info(State(s): State<App>, h: HeaderMap) -> Api {
    s.admin(&h).await?;
    let t = token(&s).await?;
    Ok(Json(
        json!({"url":format!("/api/emby/webhook?key={t}"),"token":t}),
    ))
}

// Only signal a change. Session details still come from the authorized dashboard.
use tokio::sync::watch;
static PLAYBACK: LazyLock<watch::Sender<u64>> = LazyLock::new(|| watch::channel(0).0);
static TEST_RECEIPT: LazyLock<watch::Sender<u64>> = LazyLock::new(|| watch::channel(0).0);

async fn changes(signal: &watch::Sender<u64>, q: &Params) -> Api {
    let mut rx = signal.subscribe();
    let current = *rx.borrow_and_update();
    if q.get("since").is_some_and(|s| *s == current.to_string()) {
        let _ = tokio::time::timeout(Duration::from_secs(20), rx.changed()).await;
    }
    let revision = rx.borrow().to_string();
    Ok(Json(json!({"revision":revision})))
}

async fn playback_changes(State(s): State<App>, h: HeaderMap, Query(q): Query<Params>) -> Api {
    s.member(&h).await?;
    changes(&PLAYBACK, &q).await
}

async fn test_receipt(State(s): State<App>, h: HeaderMap, Query(q): Query<Params>) -> Api {
    s.admin(&h).await?;
    if s.preview {
        return Err(err(405, "只读预览不接收 Webhook，请在正式面板验证。"));
    }
    changes(&TEST_RECEIPT, &q).await
}

fn is_test(event: &str, body: &Value) -> bool {
    matches!(
        event.rsplit('.').next(),
        Some("test" | "notificationtest" | "testnotification" | "testmessage")
    ) || (matches!(event, "" | "system.notification" | "notification")
        && ["Title", "Name", "Description", "Message"]
            .iter()
            .any(|key| {
                let msg = body[*key].as_str().unwrap_or_default().to_lowercase();
                msg.contains("test notification")
                    || msg.contains("测试通知")
                    || msg.contains("test message")
            }))
}

#[derive(Clone, Copy, PartialEq)]
enum Event {
    Start,
    Progress,
    Stop,
}

// Keep matching hidden open records until the session ends, including on polls.
async fn record(
    db: &mut SqliteConnection,
    user: &str,
    name: &Value,
    item: &Value,
    session: &Value,
    event: Event,
    mut position: i64,
) -> Api<Option<i64>> {
    let Some(id) = text(&item["Id"]) else {
        return Ok(None);
    };
    let sid = text(&session["Id"]);
    let mut duration = secs(&item["RunTimeTicks"]);
    let series = text(&item["SeriesId"]);
    let season = integer(&item["ParentIndexNumber"]);
    let key = work_key(item["Type"].as_str().unwrap_or_default(), item);
    let stamp = iso(now());
    let end = (event == Event::Stop).then_some(&stamp);
    if let Some(sid) = sid {
        let open = sqlx::query("SELECT id,position_sec,duration_sec FROM play_records WHERE emby_user_id=? AND session_id=? AND item_id=? AND ended_at IS NULL ORDER BY id DESC LIMIT 1")
            .bind(user).bind(sid).bind(id).fetch_optional(&mut *db).await?;
        if let Some(r) = open {
            let row: i64 = r.get("id");
            if event != Event::Start {
                if position == 0 {
                    position = r.get::<Option<i64>, _>("position_sec").unwrap_or_default();
                }
                if let Some(old) = r.get::<Option<i64>, _>("duration_sec").filter(|x| *x != 0) {
                    duration = old;
                }
            }
            sqlx::query("UPDATE play_records SET position_sec=?,ended_at=?,duration_sec=?,series_id=COALESCE(?,series_id),season=COALESCE(?,season),work_key=COALESCE(?,work_key) WHERE id=?")
                .bind(position).bind(end).bind(duration).bind(series).bind(season).bind(key).bind(row).execute(db).await?;
            return Ok(Some(row));
        }
        if event != Event::Start && sqlx::query("SELECT 1 FROM play_records WHERE emby_user_id=? AND session_id=? AND item_id=? AND deleted_at IS NOT NULL LIMIT 1")
            .bind(user).bind(sid).bind(id).fetch_optional(&mut *db).await?.is_some() { return Ok(None); }
    }
    let inserted = sqlx::query("INSERT INTO play_records (emby_user_id,user_name,item_id,item_name,item_type,series_name,series_id,work_key,season,episode,started_at,ended_at,duration_sec,position_sec,method,device,client,ip,session_id)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,'webhook',?,?,?,?)")
        .bind(user).bind(text(name)).bind(id).bind(text(&item["Name"])).bind(text(&item["Type"])).bind(text(&item["SeriesName"]))
        .bind(series).bind(key).bind(season).bind(integer(&item["IndexNumber"])).bind(&stamp).bind(end).bind(duration).bind(position)
        .bind(text(&session["DeviceName"])).bind(text(&session["Client"])).bind(text(&session["RemoteEndPoint"])).bind(sid).execute(db).await?;
    Ok(Some(inserted.last_insert_rowid()))
}

async fn webhook(
    State(s): State<App>,
    Query(q): Query<Params>,
    headers: HeaderMap,
    body: axum::body::Bytes,
) -> Api {
    let key = q.get("key").map(String::as_str).unwrap_or_default();
    if key.is_empty() || key != token(&s).await? {
        return Err(err(401, "bad token"));
    }
    // The Emby plugin can wrap the JSON payload in a form field.
    let content_type = headers
        .get("content-type")
        .and_then(|v| v.to_str().ok())
        .unwrap_or_default();
    let b: Value = if content_type.starts_with("application/x-www-form-urlencoded") {
        url::form_urlencoded::parse(&body)
            .find(|(k, _)| k.eq_ignore_ascii_case("data"))
            .and_then(|(_, v)| serde_json::from_str(&v).ok())
            .unwrap_or_default()
    } else if content_type.starts_with("multipart/form-data") {
        let text = String::from_utf8_lossy(&body);
        let raw = text
            .find('{')
            .zip(text.rfind('}'))
            .and_then(|(a, z)| text.get(a..=z));
        raw.and_then(|v| serde_json::from_str(v).ok())
            .unwrap_or_default()
    } else if body.is_empty() {
        Value::Null
    } else {
        serde_json::from_slice(&body)?
    };
    let ev = b["Event"].as_str().unwrap_or_default().to_lowercase();
    if is_test(&ev, &b) {
        TEST_RECEIPT.send_replace(rand::random());
        return Ok(Json(json!({"ok":true,"event":ev,"record":null})));
    }
    let notify = matches!(
        ev.as_str(),
        "playback.start"
            | "playback.stop"
            | "playback.pause"
            | "playback.unpause"
            | "playback.resume"
            | "playback.end"
    );
    let event = if ev.contains("start") {
        Some(Event::Start)
    } else if ev.contains("stop") || ev.contains("end") {
        Some(Event::Stop)
    } else if ev.contains("pause") || ev.contains("progress") || ev == "playback.resume" {
        Some(Event::Progress)
    } else {
        None
    };
    let mut id = None;
    if let (Some(user), Some(event)) = (text(&b["User"]["Id"]), event) {
        // Emby can clear Session.PlayState before delivering pause/stop.
        let position = [
            &b["PlaybackInfo"]["PositionTicks"],
            &b["PositionTicks"],
            &b["PlayState"]["PositionTicks"],
            &b["Session"]["PlayState"]["PositionTicks"],
            &b["Session"]["PositionTicks"],
            &b["Item"]["UserData"]["PlaybackPositionTicks"],
        ]
        .into_iter()
        .map(secs)
        .find(|p| *p > 0)
        .unwrap_or_default();
        let mut tx = s.db.begin_with("BEGIN IMMEDIATE").await?;
        id = record(
            &mut tx,
            user,
            &b["User"]["Name"],
            &b["Item"],
            &b["Session"],
            event,
            position,
        )
        .await?;
        tx.commit().await?;
        // A pause can arrive before the first scheduled session poll.
        if ev == "playback.pause" && position == 0 {
            if let (Some(row), Some(sid), Some(item)) =
                (id, text(&b["Session"]["Id"]), text(&b["Item"]["Id"]))
            {
                if let Ok(Ok(Value::Array(sessions))) = tokio::time::timeout(
                    Duration::from_secs(2),
                    s.emby("GET", "/emby/Sessions", None),
                )
                .await
                {
                    if let Some(session) = sessions.iter().find(|v| {
                        text(&v["Id"]) == Some(sid)
                            && text(&v["UserId"]) == Some(user)
                            && text(&v["NowPlayingItem"]["Id"]) == Some(item)
                    }) {
                        let paused = secs(&session["PlayState"]["PositionTicks"]);
                        if paused > 0 {
                            sqlx::query("UPDATE play_records SET position_sec=? WHERE id=? AND ended_at IS NULL")
                                .bind(paused).bind(row).execute(&s.db).await?;
                        }
                    }
                }
            }
        }
    }
    if notify {
        PLAYBACK.send_modify(|revision| *revision = revision.wrapping_add(1));
    }
    Ok(Json(json!({"ok":true,"event":ev,"record":id})))
}

pub async fn poll(s: &App) -> Api<()> {
    if s.preview {
        return Ok(());
    }
    let Ok(Value::Array(sessions)) = s.emby("GET", "/emby/Sessions", None).await else {
        return Ok(());
    };
    let mut active = HashSet::new();
    let mut tx = s.db.begin_with("BEGIN IMMEDIATE").await?;
    for session in &sessions {
        let item = &session["NowPlayingItem"];
        let (Some(user), Some(id)) = (text(&session["UserId"]), text(&item["Id"])) else {
            continue;
        };
        active.insert((user, id, text(&session["Id"]).unwrap_or_default()));
        record(
            &mut tx,
            user,
            &session["UserName"],
            item,
            session,
            Event::Progress,
            secs(&session["PlayState"]["PositionTicks"]),
        )
        .await?;
    }
    let at = now();
    let open = sqlx::query("SELECT id,emby_user_id,COALESCE(item_id,''),COALESCE(session_id,'') FROM play_records WHERE ended_at IS NULL AND started_at < ?")
        .bind(iso(at-90_000)).fetch_all(&mut *tx).await?;
    for r in open {
        if !active.contains(&(
            r.get::<&str, _>(1),
            r.get::<&str, _>(2),
            r.get::<&str, _>(3),
        )) {
            sqlx::query("UPDATE play_records SET ended_at=? WHERE id=?")
                .bind(iso(at))
                .bind(r.get::<i64, _>(0))
                .execute(&mut *tx)
                .await?;
        }
    }
    sqlx::query("DELETE FROM play_records WHERE deleted_at IS NOT NULL AND ended_at < ?")
        .bind(iso(at - 300_000))
        .execute(&mut *tx)
        .await?;
    tx.commit().await?;
    Ok(())
}

fn item_key(row: &Value) -> String {
    text(&row["item_id"])
        .map(str::to_owned)
        .unwrap_or_else(|| format!("r:{}", row["id"]))
}
fn meta<'a>(data: &'a Metadata, id: Option<&str>) -> &'a Value {
    id.and_then(|k| data.get(k)).unwrap_or(&Value::Null)
}
fn series<'a>(row: &'a Value, data: &'a Metadata) -> Option<&'a str> {
    let id = text(&row["item_id"]);
    match row["item_type"].as_str()? {
        "Series" => id,
        "Episode" => text(&row["series_id"]).or_else(|| text(&meta(data, id)["SeriesId"])),
        _ => None,
    }
}
fn season(row: &Value, data: &Metadata) -> Option<i64> {
    let v = if row["season"].is_null() {
        &meta(data, text(&row["item_id"]))["ParentIndexNumber"]
    } else {
        &row["season"]
    };
    integer(v).filter(|n| *n >= 0)
}

// History cards tolerate upstream failures. Scope resolution for writes must fail closed.
async fn metadata(
    s: &App,
    data: &mut Metadata,
    ids: Vec<String>,
    fields: &str,
    strict: bool,
) -> Api<()> {
    let mut seen = HashSet::new();
    let ids: Vec<_> = ids
        .iter()
        .filter(|id| !data.contains_key(*id) && seen.insert(*id))
        .map(String::as_str)
        .collect();
    let timeout = Duration::from_secs(if fields.contains("RunTimeTicks") {
        15
    } else {
        5
    });
    for chunk in ids.chunks(80) {
        let path = format!(
            "/emby/Items?Ids={}&Fields={}",
            urlencoding::encode(&chunk.join(",")),
            urlencoding::encode(fields)
        );
        match tokio::time::timeout(timeout, s.emby("GET", &path, None)).await {
            Ok(Ok(result)) => {
                for item in result["Items"].as_array().into_iter().flatten() {
                    if let Some(id) = text(&item["Id"]) {
                        data.insert(id.to_owned(), item.clone());
                    }
                }
            }
            _ if strict => return Err(err(503, "暂时无法确认剧集范围，请稍后重试。")),
            _ => (),
        }
    }
    Ok(())
}

fn normalized(v: &str) -> String {
    v.to_lowercase()
        .chars()
        .filter(|c| !c.is_whitespace() && !"·:：-—_()（）[]【】!！?？,.，。".contains(*c))
        .collect()
}
static MISSES: LazyLock<Mutex<HashMap<String, i64>>> = LazyLock::new(Default::default);
async fn lookup(s: &App, term: &str, show: bool, ready: bool) -> Option<String> {
    let kind = if show { "Series" } else { "Movie" };
    let wanted = normalized(term);
    let path = format!("/emby/Items?SearchTerm={}&Recursive=true&Limit=10&Fields=ProviderIds&IncludeItemTypes={kind}",urlencoding::encode(term));
    if let Ok(Ok(result)) =
        tokio::time::timeout(Duration::from_secs(5), s.emby("GET", &path, None)).await
    {
        let keys: HashSet<_> = result["Items"]
            .as_array()
            .into_iter()
            .flatten()
            .filter(|i| normalized(i["Name"].as_str().unwrap_or_default()) == wanted)
            .filter_map(|i| work_key(kind, i))
            .collect();
        if keys.len() == 1 {
            return keys.into_iter().next();
        }
    }
    if !ready {
        return None;
    }
    let result = requests::tmdb_search(s, term).await.ok()?;
    let keys: HashSet<_> = result["items"]
        .as_array()?
        .iter()
        .filter(|i| i["kind"] == if show { "series" } else { "movie" })
        .filter(|i| {
            ["title", "original"]
                .iter()
                .any(|k| normalized(i[*k].as_str().unwrap_or_default()) == wanted)
        })
        .filter_map(|i| text(&i["movieKey"]))
        .collect();
    if keys.len() == 1 {
        keys.into_iter().next().map(str::to_owned)
    } else {
        None
    }
}

async fn by_title(s: &App, row: &Value, cache: &mut Params, ready: bool) -> Option<String> {
    let show = matches!(row["item_type"].as_str(), Some("Series" | "Episode"));
    let name = if show {
        text(&row["series_name"])
    } else {
        text(&row["item_name"]).or_else(|| text(&row["series_name"]))
    }?
    .trim();
    if name.is_empty() {
        return None;
    }
    let k = format!("{show}:{}", normalized(name));
    if let Some(key) = cache.get(&k) {
        return Some(key.clone());
    }
    if MISSES
        .lock()
        .unwrap()
        .get(&k)
        .is_some_and(|at| now() - at < 6 * 3600_000)
    {
        return None;
    }
    let key = lookup(s, name, show, ready).await;
    if let Some(found) = &key {
        MISSES.lock().unwrap().remove(&k);
        cache.insert(k, found.clone());
    } else {
        MISSES.lock().unwrap().insert(k, now());
    }
    key
}

async fn history(s: &App, rows: &[Value], viewers: Option<&Params>) -> Api<Vec<Value>> {
    let mut counts = HashMap::new();
    let mut latest = Vec::new();
    for row in rows {
        let item = item_key(row);
        let key = if viewers.is_some() {
            json!([row["emby_user_id"], item]).to_string()
        } else {
            item
        };
        let n = counts.entry(key.clone()).or_insert(0usize);
        *n += 1;
        if *n == 1 {
            latest.push((key, row));
        }
    }
    if latest.is_empty() {
        return Ok(vec![]);
    }
    let mut data = Metadata::new();
    let ids = latest
        .iter()
        .filter_map(|(_, r)| text(&r["item_id"]).map(str::to_owned))
        .collect();
    metadata(
        s,
        &mut data,
        ids,
        "RunTimeTicks,SeriesId,ProviderIds",
        false,
    )
    .await?;
    let shows = latest
        .iter()
        .filter(|(_, r)| r["item_type"] == "Episode")
        .filter_map(|(_, r)| series(r, &data).map(str::to_owned))
        .collect();
    metadata(s, &mut data, shows, "ProviderIds", false).await?;
    let owners: HashSet<_> = latest
        .iter()
        .filter_map(|(_, r)| r["emby_user_id"].as_str())
        .collect();
    let saved = sqlx::query("SELECT emby_user_id,item_key,status FROM watch_marks WHERE emby_user_id IN (SELECT value FROM json_each(?)) AND status IN ('done','watching')")
        .bind(json!(owners).to_string()).fetch_all(&s.db).await?;
    let marks: HashMap<(String, String), String> = saved
        .iter()
        .map(|r| ((r.get(0), r.get(1)), r.get(2)))
        .collect();
    let ready = requests::tmdb_ready(s).await?;
    let mut cache = Params::new();
    let mut learned = Vec::new();
    let mut items = Vec::new();
    for (key, r) in latest {
        let owner = r["emby_user_id"].as_str().unwrap_or_default();
        let kind = r["item_type"].as_str().unwrap_or_default();
        let episode = kind == "Episode";
        let show = series(r, &data);
        let id = text(&r["item_id"]);
        let work = meta(&data, if episode { show } else { id });
        let mut stored = text(&r["work_key"]).map(str::to_owned);
        if stored.is_none() {
            stored = work_key(if episode { "Series" } else { kind }, work);
            if stored.is_none() {
                stored = by_title(s, r, &mut cache, ready).await;
            }
            if let Some(k) = &stored {
                learned.push((r["id"].as_i64().unwrap(), k.clone()));
            }
        }
        let tmdb = stored
            .as_deref()
            .and_then(requests::parse_movie_key)
            .map(|(_, id)| id.to_string())
            .or_else(|| provider(work));
        let poster = if ready {
            library::artwork_path(kind, tmdb.as_deref(), "poster")
        } else {
            None
        };
        let ticks = &meta(&data, id)["RunTimeTicks"];
        let runtime = Some(secs(ticks))
            .filter(|n| *n > 0)
            .or_else(|| integer(&r["duration_sec"]).filter(|n| *n > 0));
        let pos = integer(&r["position_sec"]).unwrap_or_default();
        let percent = runtime
            .filter(|n| *n > 0)
            .map(|n| ((pos as f64 / n as f64 * 100.).round() as i64).min(100));
        let playing = text(&r["ended_at"]).is_none();
        let auto = if !playing && percent.unwrap_or(100) >= 90 {
            "done"
        } else {
            "watching"
        };
        let status = marks
            .get(&(owner.to_owned(), item_key(r)))
            .map(String::as_str)
            .unwrap_or(auto);
        let title = text(&r["series_name"]);
        let label = title.map(|_| {
            let mut label = String::new();
            if !r["season"].is_null() {
                label.push_str(&format!("S{}", r["season"]));
            }
            if !r["episode"].is_null() {
                label.push_str(&format!("E{}", r["episode"]));
            }
            label
        });
        let mut card = json!({
            "key":key,"recordId":r["id"],"itemId":r["item_id"],"title":title.or_else(|| text(&r["item_name"])).unwrap_or("未知内容"),
            "episode":label,"name":title.map(|_| &r["item_name"]),"type":r["item_type"],"season":if episode {season(r,&data)} else {None},
            "canGroupSeries":show.is_some(),"poster":poster,"tmdbId":tmdb,"plays":counts[&key],"lastAt":r["started_at"],
            "positionSec":pos,"runtimeSec":runtime,"percent":percent,"status":status,"player":text(&r["client"]).or_else(|| text(&r["device"]))
        });
        if let Some(viewers) = viewers {
            card["userId"] = json!(owner);
            card["user"] = json!(viewers
                .get(owner)
                .map(String::as_str)
                .or_else(|| r["user_name"].as_str()));
            card["playing"] = json!(playing);
            card["users"] = json!(1);
        }
        items.push(card);
    }
    if !learned.is_empty() && !s.preview {
        let mut tx = s.db.begin().await?;
        for (id, key) in learned {
            sqlx::query(
                "UPDATE play_records SET work_key=? WHERE id=? AND NULLIF(work_key,'') IS NULL",
            )
            .bind(key)
            .bind(id)
            .execute(&mut *tx)
            .await?;
        }
        tx.commit().await?;
    }
    Ok(items)
}

fn hours(stats: &Value) -> f64 {
    (stats["secs"].as_f64().unwrap_or_default() / 360.).round() / 10.
}
async fn admin_plays(State(s): State<App>, h: HeaderMap, Query(q): Query<Params>) -> Api {
    s.admin(&h).await?;
    let user = q.get("user").filter(|x| !x.is_empty());
    let search = q.get("search").filter(|x| !x.is_empty());
    let limit = q
        .get("limit")
        .map_or(100., |v| v.trim().parse::<f64>().unwrap_or_default());
    if limit.fract() != 0.
        || !(1. ..=500.).contains(&limit)
        || [user, search]
            .into_iter()
            .flatten()
            .any(|v| v.encode_utf16().count() > 256)
    {
        return Err(err(400, "筛选参数不对。"));
    }
    let pattern = search.map(|v| format!("%{v}%"));
    let mut rows: Vec<_> = sqlx::query("SELECT * FROM play_records WHERE deleted_at IS NULL AND (?1 IS NULL OR emby_user_id=?1)
        AND (?2 IS NULL OR item_name LIKE ?2 OR series_name LIKE ?2) ORDER BY started_at DESC,id DESC LIMIT ?3")
        .bind(user).bind(pattern).bind(limit as i64).fetch_all(&s.db).await?.iter().map(row_json).collect();
    let viewers: Vec<_> = sqlx::query("SELECT viewers.id, COALESCE(NULLIF(p.name,''),(
        SELECT r.user_name FROM play_records r WHERE r.emby_user_id=viewers.id AND r.deleted_at IS NULL
        AND NULLIF(r.user_name,'') IS NOT NULL ORDER BY r.started_at DESC,r.id DESC LIMIT 1),'未知用户') AS name
        FROM (SELECT emby_user_id AS id FROM panel_users WHERE NULLIF(emby_user_id,'') IS NOT NULL
        UNION SELECT emby_user_id FROM play_records WHERE deleted_at IS NULL) viewers LEFT JOIN panel_users p ON p.emby_user_id=viewers.id
        ORDER BY name COLLATE NOCASE,viewers.id").fetch_all(&s.db).await?.iter().map(row_json).collect();
    let names = viewers
        .iter()
        .map(|v| {
            (
                v["id"].as_str().unwrap_or_default().to_owned(),
                v["name"].as_str().unwrap_or_default().to_owned(),
            )
        })
        .collect();
    let items = history(&s, &rows, Some(&names)).await?;
    for r in &mut rows {
        r["playing"] = json!(r["ended_at"].is_null());
    }
    let since = iso(now() - 7 * 86_400_000);
    let stats = row_json(&sqlx::query("SELECT COUNT(*) AS plays,COUNT(DISTINCT emby_user_id) AS people,SUM(position_sec) AS secs FROM play_records
        WHERE deleted_at IS NULL AND started_at>=?1 AND (?2 IS NULL OR emby_user_id=?2)").bind(&since).bind(user).fetch_one(&s.db).await?);
    let by_user: Vec<_> = sqlx::query("SELECT user_name,COUNT(*) AS plays,SUM(position_sec) AS secs FROM play_records WHERE deleted_at IS NULL
        AND started_at>=?1 AND (?2 IS NULL OR emby_user_id=?2) GROUP BY emby_user_id ORDER BY plays DESC LIMIT 8")
        .bind(since).bind(user).fetch_all(&s.db).await?.iter().map(row_json).collect();
    Ok(Json(
        json!({"rows":rows,"items":items,"viewers":viewers,"stats":{"plays":stats["plays"],"people":stats["people"],"hours":hours(&stats)},"byUser":by_user}),
    ))
}
async fn my_plays(State(s): State<App>, h: HeaderMap) -> Api {
    let m = s.member(&h).await?;
    let Some(owner) = text(&m["emby_user_id"]) else {
        return Ok(Json(json!({"items":[],"total":0,"hours":0})));
    };
    let rows: Vec<_> = sqlx::query("SELECT * FROM play_records WHERE deleted_at IS NULL AND emby_user_id=? ORDER BY started_at DESC,id DESC LIMIT 600")
        .bind(owner).fetch_all(&s.db).await?.iter().map(row_json).collect();
    let stats = row_json(&sqlx::query("SELECT COUNT(*) AS total,SUM(position_sec) AS secs FROM play_records WHERE deleted_at IS NULL AND emby_user_id=?")
        .bind(owner).fetch_one(&s.db).await?);
    let items = history(&s, &rows, None).await?;
    Ok(Json(
        json!({"items":items,"total":stats["total"],"hours":hours(&stats)}),
    ))
}

fn bound_user(m: &Value) -> Api<&str> {
    text(&m["emby_user_id"]).ok_or_else(|| err(400, "没有绑定 Emby 账号"))
}
fn watch_status(b: &Value) -> Option<&str> {
    b["status"]
        .as_str()
        .filter(|v| matches!(*v, "done" | "watching"))
}
async fn save_mark(db: &mut SqliteConnection, owner: &str, key: &str, status: &str) -> Api<()> {
    sqlx::query("INSERT INTO watch_marks(emby_user_id,item_key,status,updated_at) VALUES (?,?,?,?)
        ON CONFLICT(emby_user_id,item_key) DO UPDATE SET status=excluded.status,updated_at=excluded.updated_at")
        .bind(owner).bind(key).bind(status).bind(iso(now())).execute(db).await?;
    Ok(())
}
async fn mark(State(s): State<App>, h: HeaderMap, Json(b): Json<Value>) -> Api {
    let m = s.member(&h).await?;
    let owner = bound_user(&m)?;
    let (Some(key), Some(status)) = (
        text(&b["key"]).filter(|k| k.encode_utf16().count() <= 240),
        watch_status(&b),
    ) else {
        return Err(err(400, "参数不对"));
    };
    let mut tx = s.db.begin_with("BEGIN IMMEDIATE").await?;
    if sqlx::query("SELECT 1 FROM play_records WHERE emby_user_id=? AND deleted_at IS NULL AND (item_id=? OR (NULLIF(item_id,'') IS NULL AND ('r:'||id)=?)) LIMIT 1")
        .bind(owner).bind(key).bind(key).fetch_optional(&mut *tx).await?.is_none() { return Err(err(404,NOT_FOUND)); }
    save_mark(&mut tx, owner, key, status).await?;
    tx.commit().await?;
    Ok(Json(json!({"ok":true})))
}

async fn targets(s: &App, row: &Value, scope: &str) -> Api<Vec<Value>> {
    if scope == "item" {
        return Ok(vec![row.clone()]);
    }
    let one_season = scope == "season";
    if row["item_type"] != "Episode" && (one_season || row["item_type"] != "Series") {
        return Err(err(400, "这条记录不支持此范围。"));
    }
    let needs = |r: &Value| {
        r["item_type"] == "Episode"
            && (text(&r["series_id"]).is_none() || (one_season && r["season"].is_null()))
    };
    let mut data = Metadata::new();
    if needs(row) {
        let ids = text(&row["item_id"])
            .into_iter()
            .map(str::to_owned)
            .collect();
        metadata(s, &mut data, ids, "SeriesId", true).await?;
    }
    let number = season(row, &data);
    let show = series(row, &data)
        .filter(|_| !one_season || number.is_some())
        .ok_or_else(|| err(409, "缺少剧集或季信息，无法确定操作范围。"))?
        .to_owned();
    let relevant: Vec<_> = sqlx::query("SELECT id,item_id,item_type,series_id,season FROM play_records WHERE emby_user_id=? AND deleted_at IS NULL AND item_id IS NOT NULL
        AND ((item_type='Episode' AND (NULLIF(series_id,'') IS NULL OR series_id=?) AND (? OR season IS NULL OR season=?)) OR (? AND item_type='Series' AND item_id=?))")
        .bind(row["emby_user_id"].as_str()).bind(&show).bind(!one_season).bind(number).bind(!one_season).bind(&show)
        .fetch_all(&s.db).await?.iter().map(row_json).collect();
    let unresolved = relevant
        .iter()
        .filter(|r| needs(r) && r["item_id"] != row["item_id"])
        .filter_map(|r| text(&r["item_id"]).map(str::to_owned))
        .collect();
    metadata(s, &mut data, unresolved, "SeriesId", true).await?;
    let mut unique = HashMap::new();
    for r in relevant {
        if series(&r, &data) == Some(show.as_str()) && (!one_season || season(&r, &data) == number)
        {
            unique.insert(item_key(&r), r);
        }
    }
    Ok(unique.into_values().collect())
}

async fn admin_action(State(s): State<App>, h: HeaderMap, Json(b): Json<Value>) -> Api {
    s.admin(&h).await?;
    action(&s, &b, "admin", None).await
}
async fn my_action(State(s): State<App>, h: HeaderMap, Json(b): Json<Value>) -> Api {
    let m = s.member(&h).await?;
    action(&s, &b, &format!("u:{}", m["id"]), Some(bound_user(&m)?)).await
}
async fn action(s: &App, b: &Value, actor: &str, restrict: Option<&str>) -> Api {
    let invalid = || err(400, "观影记录操作参数不对。");
    let id = integer(&b["recordId"])
        .filter(|v| (1..=9_007_199_254_740_991).contains(v))
        .ok_or_else(invalid)?;
    let scope = text(&b["scope"])
        .filter(|v| matches!(*v, "item" | "season" | "series"))
        .ok_or_else(invalid)?;
    let count = b.as_object().ok_or_else(invalid)?.len();
    let status = match b["action"].as_str() {
        Some("mark") if count == 4 => Some(watch_status(b).ok_or_else(invalid)?),
        Some("delete") if count == 3 => None,
        _ => return Err(invalid()),
    };
    if scope != "item" && status == Some("watching") {
        return Err(err(400, "整季或整剧只能标记完成。"));
    }
    let row = sqlx::query("SELECT * FROM play_records WHERE id=?1 AND deleted_at IS NULL AND (?2 IS NULL OR emby_user_id=?2)")
        .bind(id).bind(restrict).fetch_optional(&s.db).await?.as_ref().map(row_json).ok_or_else(|| err(404,NOT_FOUND))?;
    let owner = row["emby_user_id"].as_str().unwrap_or_default();
    let targets = targets(s, &row, scope).await?;
    let mut tx = s.db.begin_with("BEGIN IMMEDIATE").await?;
    if targets.is_empty()
        || sqlx::query(
            "SELECT 1 FROM play_records WHERE id=? AND emby_user_id=? AND deleted_at IS NULL",
        )
        .bind(id)
        .bind(owner)
        .fetch_optional(&mut *tx)
        .await?
        .is_none()
    {
        return Err(err(404, "找不到可操作的观影记录。"));
    }
    let mut affected = 0u64;
    for target in targets {
        let key = item_key(&target);
        let (field, value) = match text(&target["item_id"]) {
            Some(item) => ("item_id", item.to_owned()),
            None => ("id", target["id"].to_string()),
        };
        let filter = format!("emby_user_id=? AND {field}=? AND deleted_at IS NULL");
        if let Some(status) = status {
            if sqlx::query(&format!(
                "SELECT 1 FROM play_records WHERE {filter} LIMIT 1"
            ))
            .bind(owner)
            .bind(&value)
            .fetch_optional(&mut *tx)
            .await?
            .is_some()
            {
                save_mark(&mut tx, owner, &key, status).await?;
                affected += 1;
            }
        } else {
            let hidden = sqlx::query(&format!("UPDATE play_records SET deleted_at=? WHERE {filter} AND ended_at IS NULL AND NULLIF(session_id,'') IS NOT NULL AND NULLIF(item_id,'') IS NOT NULL"))
                .bind(iso(now())).bind(owner).bind(&value).execute(&mut *tx).await?.rows_affected();
            let removed = sqlx::query(&format!("DELETE FROM play_records WHERE {filter}"))
                .bind(owner)
                .bind(&value)
                .execute(&mut *tx)
                .await?
                .rows_affected();
            if hidden + removed > 0 {
                sqlx::query("DELETE FROM watch_marks WHERE emby_user_id=? AND item_key=?")
                    .bind(owner)
                    .bind(key)
                    .execute(&mut *tx)
                    .await?;
                affected += hidden + removed;
            }
        }
    }
    if affected > 0 && !s.preview {
        sqlx::query("INSERT INTO audit_log(actor,action,target,detail) VALUES (?,?,?,?)")
            .bind(actor)
            .bind(if status.is_some() {
                "history.mark"
            } else {
                "history.delete"
            })
            .bind(owner)
            .bind(json!({"recordId":id,"scope":scope,"affected":affected}).to_string())
            .execute(&mut *tx)
            .await?;
    }
    tx.commit().await?;
    Ok(Json(json!({"ok":true,"affected":affected})))
}
