//! Interactive UI asks: an agent shows the user a `cadencr-ui` widget through
//! the blocking `project_ask_ui` MCP tool and waits, inside that tool call,
//! for the answer.
//!
//! Nothing here is persisted. A pending ask lives as long as the control
//! request of the tool call that raised it: the agent's turn ending, the call
//! being cancelled or the service stopping all end it. Independent of the
//! provider permission bridges and of the `GateRegistry`: the session only
//! shows a question gate (with the ask's request id) while it waits.

mod model;
mod registry;
pub mod routes;
mod validate;
mod wait;

pub use model::{UiAskAnswerRequest, UiAskCancelReason, UiAskDto, UiAskOutcome, UiAskResult};
pub use registry::{NewUiAsk, UiAskNotFound, UiAskRegistry, UiAskTicket};
pub use validate::{normalize_title, validate_spec};
pub(crate) use wait::{wait_for_answer, UI_ASK_TIMEOUT};
