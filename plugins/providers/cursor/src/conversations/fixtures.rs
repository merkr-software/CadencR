//! Synthetic Cursor conversations, for this module's tests and, included by
//! path, for `tests/proxy_e2e.rs`.
#![allow(dead_code, reason = "each including test target uses a part of it")]

use std::path::Path;

use serde_json::{json, Value};
use sqlx::sqlite::{SqliteConnectOptions, SqliteConnection, SqliteJournalMode};
use sqlx::Connection;

/// 2026-01-02T03:04:05Z.
pub const START_MS: u64 = 1_767_323_045_000;

pub fn number(field: u32, value: u64) -> Vec<u8> {
    let mut bytes = varint(u64::from(field) << 3);
    bytes.extend(varint(value));
    bytes
}

pub fn bytes(field: u32, value: &[u8]) -> Vec<u8> {
    let mut bytes = varint(u64::from(field) << 3 | 2);
    bytes.extend(varint(value.len() as u64));
    bytes.extend(value);
    bytes
}

pub fn text(field: u32, value: &str) -> Vec<u8> {
    bytes(field, value.as_bytes())
}

pub fn message(fields: &[Vec<u8>]) -> Vec<u8> {
    fields.concat()
}

fn varint(mut value: u64) -> Vec<u8> {
    let mut bytes = Vec::new();
    while value >= 0x80 {
        bytes.push(value as u8 | 0x80);
        value >>= 7;
    }
    bytes.push(value as u8);
    bytes
}

/// Builds one `store.db`, dates advancing by a second at each step.
pub struct Conversation {
    blobs: Vec<(String, Vec<u8>)>,
    turns: Vec<[u8; 32]>,
    description: Value,
    clock: u64,
}

impl Conversation {
    pub fn new(id: &str) -> Self {
        Self {
            blobs: Vec::new(),
            turns: Vec::new(),
            description: json!({
                "agentId": id, "name": "New Agent", "createdAt": START_MS, "mode": "default"
            }),
            clock: START_MS,
        }
    }

    pub fn named(mut self, name: &str) -> Self {
        self.description["name"] = json!(name);
        self
    }

    pub fn subagent(mut self) -> Self {
        self.description["subagentInfo"] = json!({ "parentAgentId": "p", "toolCallId": "t" });
        self
    }

    pub fn blob(&mut self, data: Vec<u8>) -> [u8; 32] {
        let mut digest = [0; 32];
        digest[..8].copy_from_slice(&(self.blobs.len() as u64 + 1).to_be_bytes());
        let id = digest.iter().map(|byte| format!("{byte:02x}")).collect();
        self.blobs.push((id, data));
        digest
    }

    fn tick(&mut self) -> u64 {
        self.clock += 1000;
        self.clock
    }

    pub fn assistant_text(&mut self, value: &str) -> [u8; 32] {
        let at = self.tick();
        let body = message(&[text(1, value), number(2, at), number(3, at + 500)]);
        self.blob(bytes(1, &body))
    }

    pub fn thinking(&mut self, value: &str) -> [u8; 32] {
        let at = self.tick();
        let body = message(&[text(1, value), number(3, at), number(4, at + 500)]);
        self.blob(bytes(3, &body))
    }

    /// A tool call of `kind`, with the JSON messages the model exchanged.
    pub fn tool(&mut self, kind: u32, tool: &str, arguments: Value, result: &str) -> [u8; 32] {
        let id = format!("call-{}", self.blobs.len());
        self.json(json!({ "role": "assistant", "content": [
            { "type": "tool-call", "toolCallId": id, "toolName": tool, "args": arguments }
        ]}));
        self.json(json!({ "role": "tool", "content": [{
            "type": "tool-result", "toolCallId": id, "toolName": tool, "result": result,
            "experimental_content": [{ "type": "text", "text": result }]
        }]}));
        let at = self.tick();
        let call = message(&[
            bytes(kind, &[]),
            text(57, &id),
            number(59, at),
            number(60, at + 500),
        ]);
        self.blob(bytes(2, &call))
    }

    /// The step Cursor leaves in place of a shortened one.
    pub fn truncated(&mut self, original: &[u8; 32]) -> [u8; 32] {
        let call = message(&[bytes(34, &bytes(1, original)), text(57, "shortened")]);
        self.blob(bytes(2, &call))
    }

    pub fn json(&mut self, value: Value) -> [u8; 32] {
        self.blob(value.to_string().into_bytes())
    }

    /// A turn whose user message has these fields.
    pub fn turn_with(&mut self, user: &[Vec<u8>], steps: &[[u8; 32]]) {
        let user = self.blob(message(user));
        let mut fields = vec![bytes(1, &user)];
        fields.extend(steps.iter().map(|step| bytes(2, step)));
        let turn = self.blob(bytes(1, &message(&fields)));
        self.turns.push(turn);
    }

    pub fn turn(&mut self, prompt: &str, steps: &[[u8; 32]]) {
        self.turn_with(&[text(1, prompt), number(25, START_MS)], steps);
    }

    /// Save it in `folder`. The returned connection keeps the write-ahead log
    /// open, as a running Cursor does; close it to leave a settled file.
    pub async fn save(mut self, folder: &Path) -> SqliteConnection {
        let turns: Vec<Vec<u8>> = self.turns.iter().map(|turn| bytes(8, turn)).collect();
        if !turns.is_empty() {
            let root = self.blob(message(&turns));
            let id: String = root.iter().map(|byte| format!("{byte:02x}")).collect();
            self.description["latestRootBlobId"] = json!(id);
        }
        std::fs::create_dir_all(folder).unwrap();
        let options = SqliteConnectOptions::new()
            .filename(folder.join("store.db"))
            .create_if_missing(true)
            .journal_mode(SqliteJournalMode::Wal);
        let mut connection = SqliteConnection::connect_with(&options).await.unwrap();
        for schema in [
            "CREATE TABLE blobs (id TEXT PRIMARY KEY, data BLOB)",
            "CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT)",
        ] {
            sqlx::query(schema).execute(&mut connection).await.unwrap();
        }
        for (id, data) in self.blobs {
            sqlx::query("INSERT INTO blobs VALUES (?1, ?2)")
                .bind(id)
                .bind(data)
                .execute(&mut connection)
                .await
                .unwrap();
        }
        let description = self.description.to_string();
        let hex: String = description
            .bytes()
            .map(|byte| format!("{byte:02x}"))
            .collect();
        sqlx::query("INSERT INTO meta VALUES ('0', ?1)")
            .bind(hex)
            .execute(&mut connection)
            .await
            .unwrap();
        connection
    }

    pub async fn save_settled(self, folder: &Path) {
        self.save(folder).await.close().await.unwrap();
    }
}
