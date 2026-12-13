use crate::*;
use axum::http::StatusCode;
use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine};
use std::{
    collections::{HashMap, HashSet, VecDeque},
    sync::{Arc, LazyLock, Mutex},
    time::Duration,
};
use subtle::ConstantTimeEq;
use tokio::sync::OnceCell;

type Params = HashMap<String, String>;
const FOLDERS: &str = "/emby/Library/VirtualFolders";
const BOTH: &str = "Movie,Series";

pub fn routes() -> Router<App> {
    Router::new()
        .route("/api/admin/dashboard", get(dashboard::<true>))
        .route("/api/dashboard", get(dashboard::<false>))
        .route("/api/admin/library", get(list::<true>))
        .route("/api/library", get(list::<false>))
        .route("/api/library/poster/{media}/{id}", get(poster))
        .route("/api/tmdb/artwork/{media}/{id}/{kind}", get(artwork))
        .route("/api/img/{id}", get(image))
}

async fn authorize(s: &App, h: &HeaderMap, admin: bool) -> Api<()> {
    if admin {
        s.admin(h).await?;
    } else {
        s.member(h).await?;
    }
    Ok(())
}
fn text(v: &Value) -> Option<&str> {
    v.as_str().filter(|x| !x.is_empty())
}
fn rows(v: &Value) -> &[Value] {
    v.as_array().map(Vec::as_slice).unwrap_or_default()
}
fn number(v: &Value) -> f64 {
    v.as_f64().unwrap_or_default()
}
fn rounded(n: f64) -> i64 {
    (n + 0.5).floor() as i64
}
fn runtime(it: &Value, scale: f64) -> Option<i64> {
    let ticks = number(&it["RunTimeTicks"]);
    (ticks != 0.).then(|| rounded(ticks / scale))
}
fn param<'a>(q: &'a Params, k: &str) -> &'a str {
    q.get(k).map(String::as_str).unwrap_or_default()
}
fn numeric(q: &Params, k: &str) -> f64 {
    let raw = param(q, k).trim();
    for (prefix, base) in [("0x", 16), ("0b", 2), ("0o", 8)] {
        if raw.get(..2).is_some_and(|s| s.eq_ignore_ascii_case(prefix)) {
            return u64::from_str_radix(&raw[2..], base).unwrap_or_default() as f64;
        }
    }
    raw.parse::<f64>()
        .ok()
        .filter(|n| !n.is_nan())
        .unwrap_or_default()
}
fn valid_id(id: &str, max: usize) -> bool {
    !id.is_empty()
        && id.len() <= max
        && !id.starts_with('0')
        && id.bytes().all(|b| b.is_ascii_digit())
}
fn valid_key(media: &str, id: &str) -> bool {
    matches!(media, "movie" | "tv") && valid_id(id, 10)
}
pub(crate) fn tmdb_provider_id(providers: &Value) -> Option<String> {
    let (_, raw) = providers
        .as_object()?
        .iter()
        .find(|(k, _)| k.eq_ignore_ascii_case("tmdb"))?;
    let id = match raw {
        Value::Number(n) => n.to_string(),
        _ => raw.as_str()?.trim().to_owned(),
    };
    valid_id(&id, 15).then_some(id)
}
fn movie_key(it: &Value) -> Option<String> {
    let media = match text(&it["Type"])? {
        "Movie" => "movie",
        "Series" => "tv",
        _ => return None,
    };
    let id = tmdb_provider_id(&it["ProviderIds"])?;
    valid_key(media, &id).then(|| format!("{media}:{id}"))
}
async fn emby_get(s: &App, path: &str, seconds: u64) -> Api<Value> {
    tokio::time::timeout(Duration::from_secs(seconds), s.emby("GET", path, None))
        .await
        .map_err(|_| err(502, "无法连接 Emby 服务器"))?
}

// Both roles and all type tabs share scans. Start the TTL only after a complete scan.
type Counts = (usize, usize);
type Scan = Arc<OnceCell<(i64, Option<Counts>)>>;
static SCANS: Mutex<VecDeque<(String, Scan)>> = Mutex::new(VecDeque::new());

#[derive(Default)]
struct Filter<'a> {
    library: &'a str,
    term: &'a str,
    tmdb: &'a str,
}
impl Filter<'_> {
    fn params(&self, types: &str) -> String {
        let mut p = url::form_urlencoded::Serializer::new(String::new());
        p.append_pair("Recursive", "true")
            .append_pair("IncludeItemTypes", types)
            .append_pair("IsPlaceHolder", "false");
        if !self.library.is_empty() {
            p.append_pair("ParentId", self.library);
        }
        if !self.term.is_empty() {
            p.append_pair("SearchTerm", self.term);
        } else {
            p.append_pair("SortBy", "DateCreated")
                .append_pair("SortOrder", "Descending");
        }
        if !self.tmdb.is_empty() {
            p.append_pair("AnyProviderIdEquals", &format!("tmdb.{}", self.tmdb));
        }
        format!("/emby/Items?{}", p.finish())
    }
    fn title(&self, it: &Value, types: &str) -> Option<String> {
        let ty = text(&it["Type"])?;
        if text(&it["Id"]).is_none()
            || !types.split(',').any(|t| t == ty)
            || it["LocationType"] == "Virtual"
            || it["IsPlaceHolder"] == true
            || it["IsMissing"] == true
        {
            return None;
        }
        let key = movie_key(it);
        if !self.tmdb.is_empty()
            && key
                .as_deref()
                .and_then(|k| k.split_once(':'))
                .map(|(_, id)| id)
                != Some(self.tmdb)
        {
            return None;
        }
        Some(key.unwrap_or_else(|| json!([ty, it["Name"], it["ProductionYear"]]).to_string()))
    }
    async fn scan(&self, s: &App) -> Option<(usize, usize)> {
        let path=format!("{}&Limit=1000&EnableImages=false&EnableUserData=false&Fields=ProductionYear%2CProviderIds",self.params(BOTH));
        let mut start = 0usize;
        let mut previous = None;
        let mut seen = HashSet::new();
        let mut movies = 0;
        loop {
            let page = emby_get(s, &format!("{path}&StartIndex={start}"), 8)
                .await
                .ok()?;
            let items = page["Items"].as_array()?;
            let first = items.first().and_then(|i| text(&i["Id"]));
            if previous.is_some() && first == previous.as_deref() {
                return None;
            }
            previous = first.map(str::to_owned);
            for it in items {
                if let Some(key) = self.title(it, BOTH) {
                    if seen.insert(key) && it["Type"] == "Movie" {
                        movies += 1;
                    }
                }
            }
            start += items.len();
            let total = page["TotalRecordCount"].as_u64().unwrap_or_default();
            if (total > 0 && start as u64 >= total) || (total == 0 && items.len() < 1000) {
                return Some((movies, seen.len() - movies));
            }
            if items.is_empty() {
                return None;
            }
        }
    }
    async fn counts(&self, s: &App) -> Option<(usize, usize)> {
        let key = json!([
            s.emby_url().await.ok()?,
            s.emby_key().await.ok()?,
            self.library,
            self.term,
            self.tmdb
        ])
        .to_string();
        let entry = {
            let mut cache = SCANS.lock().unwrap();
            cache.retain(|(_, e)| e.get().is_none_or(|(expires, _)| *expires > now()));
            if let Some((_, e)) = cache.iter().find(|(k, _)| k == &key) {
                e.clone()
            } else {
                if cache.len() >= 32 {
                    cache.pop_front();
                }
                let e = Arc::new(OnceCell::new());
                cache.push_back((key, e.clone()));
                e
            }
        };
        entry
            .get_or_init(|| async {
                let result = self.scan(s).await;
                (if result.is_some() { now() + 120_000 } else { 0 }, result)
            })
            .await
            .1
    }
}

async fn use_tmdb(s: &App) -> Api<bool> {
    Ok(settings::library_poster_source(s).await? == "tmdb")
}
fn priority(it: &Value, tmdb: bool) -> u8 {
    let has_image = if tmdb {
        movie_key(it).is_some()
    } else {
        text(&it["ImageTags"]["Primary"]).is_some()
    };
    4 * has_image as u8 + (number(&it["RunTimeTicks"]) != 0.) as u8
}
fn card(it: &Value, tmdb: bool, configured: bool) -> Value {
    static DAY: LazyLock<regex::Regex> =
        LazyLock::new(|| regex::Regex::new(r"^[0-9]{4}-[0-9]{2}-[0-9]{2}").unwrap());
    let day = text(&it["DateCreated"])
        .and_then(|d| DAY.find(d))
        .map(|m| m.as_str());
    let poster = if configured {
        movie_key(it).map(|key| {
            format!(
                "/api/library/poster/{}?sig={}",
                key.replace(':', "/"),
                signature(&key, None)
            )
        })
    } else if !tmdb && text(&it["ImageTags"]["Primary"]).is_some() {
        text(&it["Id"]).map(|id| format!("/api/img/{id}?h=320"))
    } else {
        None
    };
    json!({"id":it["Id"],"name":it["Name"],"type":it["Type"],"year":it["ProductionYear"],"addedAt":day,
           "rating":it["CommunityRating"],"runtimeMin":runtime(it,600_000_000.),"poster":poster})
}
async fn list<const ADMIN: bool>(
    State(s): State<App>,
    h: HeaderMap,
    Query(q): Query<Params>,
) -> Api {
    authorize(&s, &h, ADMIN).await?;
    let offset = numeric(&q, "start");
    let start = if offset.fract() == 0. && (0.0..=9_007_199_254_740_991.).contains(&offset) {
        offset as u64
    } else {
        0
    };
    let n = numeric(&q, "limit").trunc();
    let limit = if n == 0. {
        60
    } else {
        n.clamp(12., 120.) as usize
    };
    let types = match param(&q, "kind") {
        "movie" => "Movie",
        "series" => "Series",
        "" => BOTH,
        _ => return Err(err(400, "无效的影视类型")),
    };
    let term = String::from_utf16_lossy(
        &param(&q, "q")
            .trim()
            .encode_utf16()
            .take(160)
            .collect::<Vec<_>>(),
    );
    let f = Filter {
        library: param(&q, "library"),
        term: &term,
        tmdb: param(&q, "tmdb").trim(),
    };
    if !f.tmdb.is_empty() && (!term.is_empty() || !valid_id(f.tmdb, 10)) {
        return Err(err(400, "请输入有效的 TMDB ID，并单独搜索"));
    }
    let tmdb = use_tmdb(&s).await?;
    let configured = tmdb && requests::tmdb_ready(&s).await?;
    let offline = || err(502, "无法连接 Emby 服务器");
    let folders = emby_get(&s, FOLDERS, 15).await.map_err(|_| offline())?;
    let libraries:Vec<_>=folders.as_array().ok_or_else(offline)?.iter().map(|l|json!({"id":l["ItemId"],"name":l["Name"],"type":text(&l["CollectionType"]),"count":null})).collect();
    if !f.library.is_empty() && !libraries.iter().any(|l| l["id"] == f.library) {
        return Err(err(404, "该媒体库不存在，请重新选择"));
    }
    let path=format!("{}&StartIndex={start}&Limit={limit}&Fields=ProductionYear%2CPremiereDate%2CDateCreated%2CRunTimeTicks%2CCommunityRating%2CProviderIds",f.params(types));
    let page = emby_get(&s, &path, 15)
        .await
        .map_err(|_| err(502, "读取媒体列表失败"))?;
    let items = rows(&page["Items"]);
    let mut indices = HashMap::new();
    let mut unique: Vec<&Value> = Vec::new();
    for it in items {
        let Some(key) = f.title(it, types) else {
            continue;
        };
        let i = *indices.entry(key).or_insert(unique.len());
        if i == unique.len() {
            unique.push(it);
        } else if priority(it, tmdb) > priority(unique[i], tmdb) {
            unique[i] = it;
        }
    }
    // Offsets include skipped versions and placeholders.
    let next = start + items.len() as u64;
    let total = page["TotalRecordCount"].as_u64().unwrap_or_default();
    let more = !items.is_empty()
        && if total > 0 {
            next < total
        } else {
            items.len() == limit
        };
    let count = if start > 0 || more {
        f.counts(&s).await.map(|(m, t)| match types {
            "Movie" => m,
            "Series" => t,
            _ => m + t,
        })
    } else {
        Some(unique.len())
    };
    let cards: Vec<_> = unique
        .into_iter()
        .take(limit)
        .map(|it| card(it, tmdb, configured))
        .collect();
    Ok(Json(
        json!({"libraries":libraries,"posterSource":if tmdb {"tmdb"}else{"emby"},"tmdbConfigured":configured,"total":count,"hasMore":more,"nextStart":next,"items":cards}),
    ))
}

async fn metadata(s: &App, mut ids: Vec<&str>, fields: &str) -> HashMap<String, Value> {
    let mut seen = HashSet::new();
    ids.retain(|id| seen.insert(*id));
    let mut result = HashMap::new();
    for chunk in ids.chunks(80) {
        let path = format!(
            "/emby/Items?Ids={}&Fields={fields}",
            urlencoding::encode(&chunk.join(","))
        );
        if let Ok(page) = emby_get(s, &path, 5).await {
            for it in rows(&page["Items"]) {
                if let Some(id) = text(&it["Id"]) {
                    result.insert(id.to_owned(), it[fields].clone());
                }
            }
        }
    }
    result
}
async fn watching(s: &App, sessions: &[Value]) -> Api<Vec<Value>> {
    let playing: Vec<_> = sessions
        .iter()
        .filter(|v| v["NowPlayingItem"].is_object())
        .collect();
    let missing = playing
        .iter()
        .map(|v| &v["NowPlayingItem"])
        .filter(|i| i["Type"] == "Episode" && text(&i["SeriesId"]).is_none())
        .filter_map(|i| text(&i["Id"]))
        .collect();
    let episodes = metadata(s, missing, "SeriesId").await;
    let enabled = !playing.is_empty() && requests::tmdb_ready(s).await?;
    let mut works = Vec::new();
    for session in playing {
        let it = &session["NowPlayingItem"];
        let id = text(&it["Id"]);
        let episode = it["Type"] == "Episode";
        let series = if episode {
            text(&it["SeriesId"]).or_else(|| episodes.get(id?).and_then(text))
        } else {
            None
        };
        let work = if episode {
            series
        } else if it["Type"] == "Movie" || it["Type"] == "Series" {
            id
        } else {
            None
        };
        // An episode's own provider ID does not identify the parent show.
        let provider = if enabled && work.is_some() && !episode {
            tmdb_provider_id(&it["ProviderIds"])
        } else {
            None
        };
        works.push((session, series, work, provider));
    }
    let providers = if enabled {
        metadata(
            s,
            works
                .iter()
                .filter(|w| w.3.is_none())
                .filter_map(|w| w.2)
                .collect(),
            "ProviderIds",
        )
        .await
    } else {
        HashMap::new()
    };
    Ok(works
        .into_iter()
        .map(|(session, series, work, provider)| {
            let tmdb = provider.or_else(|| providers.get(work?).and_then(tmdb_provider_id));
            watch_row(session, series, tmdb.as_deref())
        })
        .collect())
}
fn watch_row(session: &Value, series: Option<&str>, tmdb: Option<&str>) -> Value {
    let it = &session["NowPlayingItem"];
    let ty = text(&it["Type"]);
    let state = &session["PlayState"];
    let pos = number(&state["PositionTicks"]);
    let ticks = number(&it["RunTimeTicks"]);
    let percent = (ticks > 0.).then(|| rounded(pos / ticks * 100.).min(100));
    let tc = &session["TranscodingInfo"];
    let mode = if tc.is_null() || (tc["IsVideoDirect"] == true && tc["IsAudioDirect"] == true) {
        "直连"
    } else if tc["IsVideoDirect"] == true {
        "音频转码"
    } else {
        "转码"
    };
    json!({"sessionId":session["Id"],"itemId":text(&it["Id"]),"user":text(&session["UserName"]).unwrap_or("未知"),"userId":text(&session["UserId"]),
        "title":text(&it["Name"]).unwrap_or_default(),"series":text(&it["SeriesName"]),"type":ty,"seriesId":series,"season":it["ParentIndexNumber"],"episode":it["IndexNumber"],
        "device":text(&session["DeviceName"]),"client":text(&session["Client"]),"remote":text(&session["RemoteEndPoint"]),"paused":state["IsPaused"]==true,
        "positionSec":rounded(pos/10_000_000.),"runtimeMin":runtime(it,600_000_000.),"runtimeSec":runtime(it,10_000_000.),"percent":percent,"mode":mode,
        "videoCodec":text(&tc["VideoCodec"]),"audioCodec":text(&tc["AudioCodec"]),"poster":artwork_path(ty.unwrap_or_default(),tmdb,"poster"),
        "backdrop":artwork_path(ty.unwrap_or_default(),tmdb,"backdrop"),"lastActivity":text(&session["LastActivityDate"])})
}

async fn dashboard<const ADMIN: bool>(State(s): State<App>, h: HeaderMap) -> Api {
    authorize(&s, &h, ADMIN).await?;
    let filter = Filter::default();
    let (info, sessions, counts, folders, titles) = tokio::join!(
        emby_get(&s, "/emby/System/Info", 8),
        emby_get(&s, "/emby/Sessions", 15),
        emby_get(&s, "/emby/Items/Counts", 15),
        emby_get(&s, FOLDERS, 15),
        filter.counts(&s)
    );
    if ADMIN && info.is_err() && sessions.is_err() {
        return Err(err(502, "无法连接 Emby 服务器"));
    }
    let info = info.unwrap_or_default();
    let mut server = Value::Null;
    if !info.is_null() {
        server = json!({});
        for (name, source) in [
            ("name", "ServerName"),
            ("version", "Version"),
            ("os", "OperatingSystem"),
            ("id", "Id"),
        ] {
            if let Some(value) = info.get(source) {
                server[name] = value.clone();
            }
        }
        if ADMIN {
            let panel = std::env::var("PANEL_PUBLIC_URL")
                .ok()
                .filter(|v| !v.is_empty())
                .unwrap_or_else(|| "http://127.0.0.1:8989".into());
            server["panelUrl"] = json!(panel.strip_suffix('/').unwrap_or(&panel));
            server["embyUrl"] = json!(s.emby_url().await?);
        }
    }
    let sessions = sessions.unwrap_or_default();
    let watched = watching(&s, rows(&sessions)).await?;
    let counts = counts.unwrap_or_default();
    let pending: i64 =
        sqlx::query_scalar("SELECT COUNT(*) FROM media_requests WHERE status='pending'")
            .fetch_one(&s.db)
            .await?;
    let members: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM panel_users")
        .fetch_one(&s.db)
        .await?;
    let recent=sqlx::query("SELECT id,title,year,user_name AS requester,created_at AS createdAt FROM media_requests WHERE status='pending' ORDER BY created_at DESC LIMIT 5").fetch_all(&s.db).await?;
    let display = settings::display_settings(&s).await?;
    Ok(Json(
        json!({"online":!info.is_null(),"embyPublicUrl":display["embyPublicUrl"],"server":server,"watching":watched,
        "pending":recent.iter().map(row_json).collect::<Vec<_>>(),
        "sessions":{"total":rows(&sessions).len(),"watching":watched.len(),"paused":watched.iter().filter(|w|w["paused"]==true).count(),"transcoding":watched.iter().filter(|w|w["mode"]!="直连").count()},
        "library":{"folders":rows(&folders.unwrap_or_default()).len(),"movies":titles.map(|t|t.0),"series":titles.map(|t|t.1),"episodes":counts["EpisodeCount"].as_u64().unwrap_or_default(),"boxSets":counts["BoxSetCount"].as_u64().unwrap_or_default()},
        "panel":{"members":members,"pendingRequests":pending}}),
    ))
}

pub(crate) fn artwork_path(ty: &str, tmdb: Option<&str>, kind: &str) -> Option<String> {
    let media = match ty {
        "Movie" => "movie",
        "Episode" | "Series" => "tv",
        _ => return None,
    };
    let id = tmdb?;
    if !valid_key(media, id) {
        return None;
    }
    let sig = signature(&format!("{media}:{id}"), Some(kind));
    Some(format!("/api/tmdb/artwork/{media}/{id}/{kind}?sig={sig}"))
}
// The two namespaces use independent, process-local keys.
fn signature(key: &str, kind: Option<&str>) -> String {
    static POSTER: LazyLock<[u8; 32]> = LazyLock::new(rand::random);
    static PLAYBACK: LazyLock<[u8; 32]> = LazyLock::new(rand::random);
    let (secret, message) = match kind {
        None => (&*POSTER, key.to_owned()),
        Some(k) => (&*PLAYBACK, format!("{k}:{key}")),
    };
    URL_SAFE_NO_PAD.encode(hmac_sha256(secret, message.as_bytes()))
}

fn hmac_sha256(secret: &[u8; 32], message: &[u8]) -> [u8; 32] {
    use hmac::{Hmac, Mac};
    let mut mac = Hmac::<sha2::Sha256>::new_from_slice(secret).expect("fixed length key");
    mac.update(message);
    mac.finalize().into_bytes().into()
}
#[test]
fn signing_vector() {
    // RFC 4231, case 1 (zero padding the key to 32 bytes is equivalent).
    let mut key = [0u8; 32];
    key[..20].fill(0x0b);
    assert_eq!(
        hex::encode(hmac_sha256(&key, b"Hi There")),
        "b0344c61d8db38535ca8afceaf0bf12b881dc200c9833da726e9376c2e32cff7"
    );
}
fn valid_signature(key: &str, kind: Option<&str>, q: &Params) -> bool {
    let sig = param(q, "sig");
    sig.len() == 43 && bool::from(sig.as_bytes().ct_eq(signature(key, kind).as_bytes()))
}
async fn poster(
    State(s): State<App>,
    h: HeaderMap,
    Path((media, id)): Path<(String, String)>,
    Query(q): Query<Params>,
) -> Api<Response> {
    s.member(&h).await?;
    if !valid_key(&media, &id) {
        return Err(err(400, "影片编号不合法"));
    }
    if !use_tmdb(&s).await? || !requests::tmdb_ready(&s).await? {
        return Err(err(404, "TMDB 海报未启用"));
    }
    let key = format!("{media}:{id}");
    if !valid_signature(&key, None, &q) {
        return Err(err(404, "没有海报"));
    }
    Ok(send_artwork(&s, &key, "poster").await)
}
async fn artwork(
    State(s): State<App>,
    h: HeaderMap,
    Path((media, id, kind)): Path<(String, String, String)>,
    Query(q): Query<Params>,
) -> Api<Response> {
    s.member(&h).await?;
    if !valid_key(&media, &id) || !matches!(kind.as_str(), "poster" | "backdrop") {
        return Err(err(400, "图片地址不合法"));
    }
    let key = format!("{media}:{id}");
    if !requests::tmdb_ready(&s).await? || !valid_signature(&key, Some(&kind), &q) {
        return Err(err(404, "没有图片"));
    }
    Ok(send_artwork(&s, &key, &kind).await)
}
async fn send_artwork(s: &App, key: &str, kind: &str) -> Response {
    match requests::tmdb_artwork(s, key, kind).await {
        Ok(url) if !url.is_empty() => (
            StatusCode::FOUND,
            [
                ("cache-control", "private, max-age=21600"),
                ("location", url.as_str()),
            ],
        )
            .into_response(),
        Ok(_) => (
            StatusCode::NOT_FOUND,
            [("cache-control", "private, max-age=300")],
            Json(json!({"error":"没有图片"})),
        )
            .into_response(),
        Err(_) => (
            StatusCode::SERVICE_UNAVAILABLE,
            [("cache-control", "no-store")],
            Json(json!({"error":"暂时无法读取 TMDB 图片"})),
        )
            .into_response(),
    }
}
async fn image(
    State(s): State<App>,
    h: HeaderMap,
    Path(id): Path<String>,
    Query(q): Query<Params>,
) -> Api<Response> {
    s.member(&h).await?;
    if id.is_empty() || !id.bytes().all(|c| c.is_ascii_alphanumeric()) {
        return Err(err(400, "无效的图片 ID"));
    }
    let height = numeric(&q, "h");
    let height = if height == 0. {
        320.
    } else {
        height.clamp(80., 1600.)
    };
    let kind = if param(&q, "type") == "backdrop" {
        "Backdrop"
    } else {
        "Primary"
    };
    let missing = || err(404, "没有海报");
    let base = s.emby_url().await.map_err(|_| missing())?;
    let res = s
        .http
        .get(format!(
            "{base}/emby/Items/{id}/Images/{kind}?maxHeight={height}&quality=85"
        ))
        .header("X-Emby-Token", s.emby_key().await.map_err(|_| missing())?)
        .header("X-Emby-Client", "EmbyPanel")
        .header("X-Emby-Client-Version", "1.0.0")
        .header("X-Emby-Device-Name", "EmbyPanel")
        .header("Accept", "application/json")
        .timeout(Duration::from_secs(15))
        .send()
        .await
        .map_err(|_| missing())?;
    if !res.status().is_success() {
        return Err(missing());
    }
    let content_type = res
        .headers()
        .get("content-type")
        .cloned()
        .unwrap_or_else(|| axum::http::HeaderValue::from_static("image/jpeg"));
    let bytes = res.bytes().await.map_err(|_| missing())?;
    Ok((
        [("cache-control", "private, max-age=86400")],
        [("content-type", content_type)],
        bytes,
    )
        .into_response())
}
