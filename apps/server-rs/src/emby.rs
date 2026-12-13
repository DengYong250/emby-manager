use crate::*;
impl App {
    pub(crate) async fn emby_url(&self) -> Api<String> {
        Ok(self
            .setting("emby_base_url")
            .await?
            .filter(|x| !x.is_empty())
            .unwrap_or_else(|| config("EMBY_BASE_URL", "http://127.0.0.1:8096"))
            .trim_end_matches('/')
            .to_owned())
    }
    pub(crate) async fn emby_key(&self) -> Api<String> {
        Ok(self
            .setting("emby_api_key")
            .await?
            .filter(|x| !x.is_empty())
            .unwrap_or_else(|| config("EMBY_API_KEY", "")))
    }
    pub(crate) async fn emby(&self, method: &str, path: &str, body: Option<Value>) -> Api<Value> {
        if self.preview
            && !matches!(method, "GET" | "HEAD")
            && !(method == "POST" && path == "/emby/Users/AuthenticateByName")
        {
            return Err(err(405, "只读预览不允许修改 Emby"));
        }
        let mut req = self
            .http
            .request(
                method.parse().map_err(|_| err(500, "无效请求"))?,
                format!("{}{path}", self.emby_url().await?),
            )
            .header("X-Emby-Token", self.emby_key().await?)
            .header("X-Emby-Client", "EmbyPanel")
            .header("X-Emby-Client-Version", "1.0.0")
            .header("X-Emby-Device-Name", "EmbyPanel")
            .header("accept", "application/json");
        if path == "/emby/System/Info" {
            req = req.timeout(Duration::from_secs(8));
        }
        if let Some(body) = body {
            req = req.json(&body);
        }
        let res = req.send().await?;
        let code = res.status();
        if !code.is_success() {
            return Err(err(
                if code.is_redirection() {
                    502
                } else {
                    code.as_u16()
                },
                format!("Emby 请求失败 ({code})"),
            ));
        }
        let text = res.text().await?;
        Ok(if text.is_empty() {
            Value::Null
        } else {
            serde_json::from_str(&text).unwrap_or(Value::String(text))
        })
    }
}
