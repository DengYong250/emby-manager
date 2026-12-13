use crate::*;
use sqlx::{
    sqlite::{SqliteConnectOptions, SqliteJournalMode, SqliteRow},
    Column, TypeInfo, ValueRef,
};

pub async fn open(dir: &std::path::Path, preview: bool) -> Api<SqlitePool> {
    if !preview {
        std::fs::create_dir_all(dir)?;
    }
    let mut opts = SqliteConnectOptions::new()
        .filename(dir.join("panel.db"))
        .read_only(preview)
        .create_if_missing(!preview)
        .foreign_keys(true)
        .busy_timeout(Duration::from_secs(10));
    if !preview {
        opts = opts.journal_mode(SqliteJournalMode::Wal);
    }
    let pool = sqlx::sqlite::SqlitePoolOptions::new()
        .max_connections(6)
        .connect_with(opts)
        .await?;
    if !preview {
        migrate(&pool).await?;
    }
    Ok(pool)
}
async fn migrate(pool: &SqlitePool) -> Api<()> {
    let mut tx = pool.begin_with("BEGIN IMMEDIATE").await?;
    sqlx::raw_sql(include_str!("schema.sql"))
        .execute(&mut *tx)
        .await?;
    for (table, column, decl) in [
        ("play_records", "series_id", "TEXT"),
        ("play_records", "deleted_at", "TEXT"),
        ("play_records", "work_key", "TEXT"),
        ("media_requests", "catalog_key", "TEXT"),
        ("media_requests", "original", "TEXT"),
        ("media_requests", "kind", "TEXT"),
        ("media_requests", "poster", "TEXT"),
        ("media_requests", "version", "INTEGER NOT NULL DEFAULT 1"),
        ("panel_users", "invite_note", "TEXT"),
    ] {
        let exists: bool =
            sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM pragma_table_info(?) WHERE name=?)")
                .bind(table)
                .bind(column)
                .fetch_one(&mut *tx)
                .await?;
        if exists {
            continue;
        }
        sqlx::query(&format!("ALTER TABLE {table} ADD COLUMN {column} {decl}"))
            .execute(&mut *tx)
            .await?;
        if column == "invite_note" {
            sqlx::query("UPDATE panel_users SET invite_note=NULLIF(TRIM(invites.note),'') FROM invites WHERE invites.code=panel_users.invite_code AND invites.note IS NOT NULL AND julianday(invites.created_at)<=julianday(panel_users.created_at)").execute(&mut *tx).await?;
        }
    }
    sqlx::query("CREATE UNIQUE INDEX IF NOT EXISTS idx_media_catalog ON media_requests(catalog_key) WHERE catalog_key IS NOT NULL").execute(&mut *tx).await?;
    tx.commit().await?;
    Ok(())
}
pub fn row_json(row: &SqliteRow) -> Value {
    Value::Object(
        row.columns()
            .iter()
            .enumerate()
            .map(|(idx, c)| {
                let raw = row.try_get_raw(idx).expect("valid column index");
                let value = if raw.is_null() {
                    Value::Null
                } else {
                    match raw.type_info().name() {
                        "INTEGER" | "BOOLEAN" => json!(row.get_unchecked::<i64, _>(idx)),
                        "REAL" => json!(row.get_unchecked::<f64, _>(idx)),
                        "TEXT" => json!(row.get_unchecked::<String, _>(idx)),
                        _ => Value::Null,
                    }
                };
                (c.name().to_owned(), value)
            })
            .collect(),
    )
}
impl App {
    pub(crate) async fn setting(&self, key: &str) -> Api<Option<String>> {
        Ok(sqlx::query_scalar("SELECT value FROM settings WHERE key=?")
            .bind(key)
            .fetch_optional(&self.db)
            .await?
            .flatten())
    }
    pub(crate) async fn set(&self, key: &str, value: &str) -> Api<()> {
        sqlx::query("INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").bind(key).bind(value).execute(&self.db).await?;
        Ok(())
    }
    pub(crate) async fn audit(
        &self,
        actor: &str,
        action: &str,
        target: &str,
        detail: Value,
    ) -> Api<()> {
        if !self.preview {
            let text = match detail {
                Value::String(s) => s,
                _ => detail.to_string(),
            };
            sqlx::query("INSERT INTO audit_log(actor,action,target,detail) VALUES(?,?,?,?)")
                .bind(actor)
                .bind(action)
                .bind(target)
                .bind(text)
                .execute(&self.db)
                .await?;
        }
        Ok(())
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[tokio::test]
    async fn legacy_invite_notes() -> Api<()> {
        let db = SqlitePool::connect("sqlite::memory:").await?;
        sqlx::raw_sql("CREATE TABLE panel_users(id INTEGER PRIMARY KEY, invite_code TEXT,created_at TEXT); INSERT INTO panel_users VALUES(1,'a','2020-01-01'),(2,'a','2022-01-01'); CREATE TABLE invites(code TEXT, note TEXT,created_at TEXT);INSERT INTO invites VALUES('a',' new ','2021-01-01')").execute(&db).await?;
        migrate(&db).await?;
        sqlx::query("UPDATE invites SET note='changed'")
            .execute(&db)
            .await?;
        migrate(&db).await?;
        let notes: Vec<Option<String>> =
            sqlx::query_scalar("SELECT invite_note FROM panel_users ORDER BY id")
                .fetch_all(&db)
                .await?;
        assert_eq!(notes, vec![None, Some("new".into())]);
        Ok(())
    }
}
