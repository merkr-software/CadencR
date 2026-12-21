//! Wire behavior through the service assembly and the authenticated /ws route.

use crate::common::start_migrated_test_server;
use futures::SinkExt;
use serde_json::json;
use tokio_tungstenite::tungstenite::Message;

#[path = "../common/ws.rs"]
mod ws;

#[tokio::test]
async fn malformed_frames_do_not_poison_the_next_command_or_cross_sockets() {
    let server = start_migrated_test_server().await;
    let mut first = ws::connect(&server.base_url).await;
    let mut second = ws::connect(&server.base_url).await;

    first.send(Message::Text("{".into())).await.unwrap();
    let error = ws::next(&mut first).await;
    assert_eq!(error["domain"], "session");
    assert_eq!(error["action"], "error");
    assert_eq!(error["payload"]["code"], "PARSE_ERROR");
    assert!(error["payload"]["message"]
        .as_str()
        .unwrap()
        .starts_with("Invalid envelope: "));
    assert!(error.get("ref").is_none());

    // Both clients use the same id. The response belongs to its socket, and
    // the inbound ref must never replace the command id in the reply.
    for (socket, action) in [(&mut first, "history.add"), (&mut second, "unknown")] {
        let request = json!({
            "id": "same", "ref": "prior", "domain": "session", "action": action,
            "payload": {"project_id": 1, "content": "one entry"}
        });
        socket
            .send(Message::Text(request.to_string().into()))
            .await
            .unwrap();
    }
    let added = ws::next(&mut first).await;
    assert_eq!(added["ref"], "same");
    assert_eq!(added["action"], "history.added");
    assert_eq!(added["payload"], json!({"added": true}));
    let unknown = ws::next(&mut second).await;
    assert_eq!(unknown["ref"], "same");
    assert_eq!(unknown["action"], "error");
    assert_eq!(
        unknown["payload"],
        json!({
            "code": "UNKNOWN_ACTION", "message": "Unknown session action: unknown"
        })
    );

    for socket in [&mut first, &mut second] {
        ws::send(socket, "session", "history.get", json!({"project_id": 1})).await;
        let history = ws::next(socket).await;
        assert_eq!(history["action"], "history.result");
        assert_eq!(history["payload"], json!({"entries": ["one entry"]}));
    }
}
