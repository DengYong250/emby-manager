mod auth;
mod db;
mod emby;
mod library;
mod plays;
mod requests;
mod settings;
mod users;
use axum::{
    extract::{ConnectInfo, Path, Query, Request, State},
    http::{HeaderMap, StatusCode, Uri},
    middleware::{self, Next},
    response::{IntoResponse, Response},
    routing::{delete, get, post, put},
    Json, Router,
};
use db::row_json;
use serde_json::{json, Value};
use sqlx::{Row, SqlitePool};
use std::{
    collections::HashMap,
    net::SocketAddr,
    sync::Arc,
    time::{Duration, Instant},
};

#[derive(Clone)]
struct App {
    db: SqlitePool,
    http: reqwest::Client,
    preview: bool,
    preview_sessions: Arc<tokio::sync::Mutex<HashMap<String, Value>>>,
}
#[derive(Debug, Clone)]
struct Error {
    status: u16,
    message: String,
}
type Api<T = Json<Value>> = Result<T, Error>;
fn err(status: u16, msg: impl Into<String>) -> Error {
    Error {
        status,
        message: msg.into(),
    }
}
impl std::fmt::Display for Error {
    fn fmt(&self, f: &mut std::fmt::Formatter) -> std::fmt::Result {
        write!(f, "{} {}", self.status, self.message)
    }
}
impl std::error::Error for Error {}
impl IntoResponse for Error {
    fn into_response(self) -> Response {
        (
            StatusCode::from_u16(self.status).unwrap_or(StatusCode::INTERNAL_SERVER_ERROR),
            Json(json!({"error":self.message})),
        )
            .into_response()
    }
}
impl From<sqlx::Error> for Error {
    fn from(e: sqlx::Error) -> Self {
        tracing::error!("SQLite: {e}");
        err(500, "数据库操作失败")
    }
}
impl From<reqwest::Error> for Error {
    fn from(e: reqwest::Error) -> Self {
        err(
            502,
            if e.is_timeout() {
                "上游请求超时"
            } else {
                "无法连接上游服务"
            },
        )
    }
}
impl From<serde_json::Error> for Error {
    fn from(_: serde_json::Error) -> Self {
        err(400, "无效 JSON")
    }
}
impl From<std::io::Error> for Error {
    fn from(e: std::io::Error) -> Self {
        tracing::error!("I/O: {e}");
        err(500, "读写失败")
    }
}
fn now() -> i64 {
    chrono::Utc::now().timestamp_millis()
}
fn config(key: &str, default: &str) -> String {
    std::env::var(key)
        .ok()
        .filter(|x| !x.is_empty())
        .unwrap_or_else(|| default.into())
}
async fn health(State(s): State<App>) -> Json<Value> {
    let info = s.emby("GET", "/emby/System/Info", None).await;
    let ok = info.is_ok();
    let info = info.unwrap_or_default();
    Json(
        json!({"ok":true,"emby":ok,"version":info["Version"],"name":info["ServerName"],"time":chrono::Utc::now().to_rfc3339_opts(chrono::SecondsFormat::Millis,true)}),
    )
}
#[derive(rust_embed::RustEmbed)]
#[folder = "../web/dist/"]
struct Web;
async fn frontend(uri: Uri) -> Api<Response> {
    let path = uri.path().trim_start_matches('/');
    if path.starts_with("api/") || path == "api" {
        return Err(err(404, "Not Found"));
    }
    let (path, file) = Web::get(path)
        .map(|f| (path, f))
        .or_else(|| Web::get("index.html").map(|f| ("index.html", f)))
        .ok_or_else(|| err(404, "未找到前端"))?;
    Ok((
        [(
            "content-type",
            mime_guess::from_path(path)
                .first_or_octet_stream()
                .to_string(),
        )],
        file.data,
    )
        .into_response())
}
struct Limits {
    preview: bool,
    window: Duration,
    max: u64,
    clients: std::sync::Mutex<HashMap<std::net::IpAddr, (Instant, u64)>>,
}
async fn guard(
    State(l): State<Arc<Limits>>,
    ConnectInfo(peer): ConnectInfo<SocketAddr>,
    req: Request,
    next: Next,
) -> Api<Response> {
    let method = req.method().as_str();
    let path = req.uri().path();
    if l.preview
        && !matches!(method, "GET" | "HEAD")
        && !(method == "POST" && matches!(path, "/api/login" | "/api/logout" | "/api/admin/logout"))
    {
        return Err(err(405, "本地预览为只读，不能修改真实数据"));
    }
    let ip = if l.preview {
        peer.ip()
    } else {
        req.headers()
            .get("x-forwarded-for")
            .and_then(|h| h.to_str().ok()?.split(',').next()?.trim().parse().ok())
            .unwrap_or(peer.ip())
    };
    {
        let mut clients = l.clients.lock().unwrap();
        let time = Instant::now();
        if clients.len() > 4096 {
            clients.retain(|_, v| time - v.0 < l.window);
        }
        let entry = clients.entry(ip).or_insert((time, 0));
        if time - entry.0 >= l.window {
            *entry = (time, 0);
        }
        entry.1 += 1;
        if entry.1 > l.max {
            let wait = (l.window - (time - entry.0)).as_secs() + 1;
            let msg = format!("操作太频繁，请 {wait} 秒后再试");
            return Ok((
                StatusCode::TOO_MANY_REQUESTS,
                Json(json!({"statusCode":429,"error":msg,"message":msg})),
            )
                .into_response());
        }
    }
    Ok(next.run(req).await)
}
fn jobs(s: App) {
    let poll = s.clone();
    tokio::spawn(async move {
        tokio::time::sleep(Duration::from_secs(5)).await;
        loop {
            if let Err(e) = plays::poll(&poll).await {
                tracing::warn!("poll: {e}");
            }
            tokio::time::sleep(Duration::from_secs(60)).await;
        }
    });
    tokio::spawn(async move {
        loop {
            if let Err(e) = users::sweep(&s).await {
                tracing::warn!("sweep: {e}");
            }
            tokio::time::sleep(Duration::from_secs(300)).await;
        }
    });
}
#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    dotenvy::from_path(".env").ok();
    dotenvy::from_path("apps/server/.env").ok();
    tracing_subscriber::fmt()
        .with_env_filter(config("LOG_LEVEL", "info"))
        .init();
    let preview = std::env::args().any(|a| a == "--local-preview");
    let default_data = if std::path::Path::new("apps/server-rs/Cargo.toml").is_file()
        && !std::path::Path::new("data/panel.db").is_file()
    {
        "apps/server/data"
    } else {
        "data"
    };
    let data = std::path::PathBuf::from(config("DATA_DIR", default_data));
    let host = if preview {
        "127.0.0.1".into()
    } else {
        config("HOST", "0.0.0.0")
    };
    let port: u16 = config("PORT", "8989").parse()?;
    if std::env::args().any(|arg| arg == "--healthcheck") {
        let response = reqwest::Client::builder()
            .no_proxy()
            .redirect(reqwest::redirect::Policy::none())
            .timeout(Duration::from_secs(5))
            .build()?
            .get(format!("http://127.0.0.1:{port}/healthz"))
            .send()
            .await?;
        if response.status() != StatusCode::NO_CONTENT {
            return Err("panel health check failed".into());
        }
        return Ok(());
    }
    let limits = Arc::new(Limits {
        preview,
        max: config("RATE_LIMIT_MAX", "1200").parse()?,
        window: humantime::parse_duration(&config("RATE_LIMIT_WINDOW", "1 minute"))?,
        clients: Default::default(),
    });
    let listener = tokio::net::TcpListener::bind((host.as_str(), port)).await?;
    let s = App {
        db: db::open(&data, preview).await?,
        http: reqwest::Client::builder()
            .timeout(Duration::from_secs(15))
            .redirect(reqwest::redirect::Policy::none())
            .build()?,
        preview,
        preview_sessions: Default::default(),
    };
    if preview
        && (s.emby_key().await?.trim().is_empty()
            || (s
                .setting("admin_password_hash")
                .await?
                .unwrap_or_default()
                .is_empty()
                && config("ADMIN_PASSWORD", "").is_empty()))
    {
        return Err("本地预览需要已初始化的面板数据".into());
    }
    let router = Router::new()
        .route("/api/health", get(health))
        .merge(auth::routes())
        .merge(settings::routes())
        .merge(users::routes())
        .merge(library::routes())
        .merge(plays::routes())
        .merge(requests::routes())
        .fallback_service(get(frontend))
        .layer(middleware::from_fn_with_state(limits, guard))
        // Liveness must not depend on Emby availability or API rate limits.
        .route("/healthz", get(|| async { StatusCode::NO_CONTENT }))
        .with_state(s.clone());
    if !preview {
        jobs(s.clone());
    }
    tracing::info!("Emby panel listening on {}", listener.local_addr()?);
    axum::serve(
        listener,
        router.into_make_service_with_connect_info::<SocketAddr>(),
    )
    .with_graceful_shutdown(shutdown())
    .await?;
    s.db.close().await;
    Ok(())
}
async fn shutdown() {
    #[cfg(unix)]
    {
        let mut term =
            tokio::signal::unix::signal(tokio::signal::unix::SignalKind::terminate()).unwrap();
        tokio::select! {_=term.recv()=>{},_=tokio::signal::ctrl_c()=>{}}
    }
    #[cfg(not(unix))]
    let _ = tokio::signal::ctrl_c().await;
}
