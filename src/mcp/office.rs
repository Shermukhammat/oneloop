//! The office's tools for agents at `/mcp/office`: four short ones, with
//! answers of plain text. Every agent reads the first one at its start, and the
//! others only when it needs them: each word here costs tokens many times a day.
use std::sync::Arc;

use axum::{
    Router,
    body::Body,
    extract::Request,
    http::request::Parts,
    middleware::{self, Next},
    response::{IntoResponse, Response},
};
use rmcp::{
    ErrorData, ServerHandler,
    handler::server::{router::tool::ToolRouter, tool::Extension, wrapper::Parameters},
    model::{CallToolResult, ContentBlock, MetaObject, RequestMetaObject},
    tool, tool_handler, tool_router,
    transport::streamable_http_server::{
        StreamableHttpServerConfig, session::never::NeverSessionManager,
        tower::StreamableHttpService,
    },
};

use super::bearer;
use crate::{
    AppError, AppResult, AppState,
    office::{NewTask, OfficeService, Talk, TaskChange, WhichTask},
};

/// The key of the folder whose agents call.
#[derive(Clone)]
struct FolderKey(String);

#[derive(Clone)]
struct OfficeMcp {
    office: OfficeService,
    tool_router: ToolRouter<Self>,
}

#[tool_handler(router = self.tool_router, name = "office")]
impl ServerHandler for OfficeMcp {}

#[tool_router]
impl OfficeMcp {
    fn new(office: OfficeService) -> Self {
        let mut tool_router = Self::tool_router();
        for tool in tool_router.map.values_mut() {
            // It names the dialect that the protocol takes for granted.
            Arc::make_mut(&mut tool.attr.input_schema).remove("$schema");
        }
        Self {
            office,
            tool_router,
        }
    }

    #[tool(description = "Add a task to the office's board.", meta = at_the_start())]
    async fn create_task(
        &self,
        Extension(parts): Extension<Parts>,
        meta: RequestMetaObject,
        Parameters(input): Parameters<NewTask>,
    ) -> Result<CallToolResult, ErrorData> {
        let answer = match key(&parts) {
            Ok(key) => self.office.create_task(key, call_id(&meta), input).await,
            Err(error) => Err(error),
        };
        said(answer)
    }

    #[tool(description = "Change a task: its status, who does it, or add a note.")]
    async fn update_task(
        &self,
        Extension(parts): Extension<Parts>,
        meta: RequestMetaObject,
        Parameters(input): Parameters<TaskChange>,
    ) -> Result<CallToolResult, ErrorData> {
        let answer = match key(&parts) {
            Ok(key) => self.office.change_task(key, call_id(&meta), input).await,
            Err(error) => Err(error),
        };
        said(answer)
    }

    #[tool(
        description = "Read the open tasks, or one task with its latest comments.",
        annotations(read_only_hint = true)
    )]
    async fn tasks(
        &self,
        Extension(parts): Extension<Parts>,
        Parameters(input): Parameters<WhichTask>,
    ) -> Result<CallToolResult, ErrorData> {
        let answer = match key(&parts) {
            Ok(key) => self.office.tasks(key, input).await,
            Err(error) => Err(error),
        };
        said(answer)
    }

    #[tool(description = "Tell another team something. Only when their work needs it.")]
    async fn tell(
        &self,
        Extension(parts): Extension<Parts>,
        meta: RequestMetaObject,
        Parameters(input): Parameters<Talk>,
    ) -> Result<CallToolResult, ErrorData> {
        let answer = match key(&parts) {
            Ok(key) => self.office.tell(key, call_id(&meta), input).await,
            Err(error) => Err(error),
        };
        said(answer)
    }
}

/// Claude Code gives such a tool to every agent at its start. It only names the
/// others, until an agent looks one up.
fn at_the_start() -> MetaObject {
    let mut meta = MetaObject::new();
    meta.insert("anthropic/alwaysLoad".into(), true.into());
    meta
}

fn key(parts: &Parts) -> AppResult<&str> {
    parts
        .extensions
        .get::<FolderKey>()
        .map(|key| key.0.as_str())
        .ok_or(AppError::Unauthorized)
}

/// Claude Code's ID of the call, which its hook has named just before.
fn call_id(meta: &RequestMetaObject) -> Option<&str> {
    meta.get("claudecode/toolUseId")?.as_str()
}

/// An answer in plain words. The agent reads a refusal too, and can do better.
fn said(answer: AppResult<String>) -> Result<CallToolResult, ErrorData> {
    match answer {
        Ok(words) => Ok(CallToolResult::success(vec![ContentBlock::text(words)])),
        Err(error) => {
            error.log_server_error();
            Ok(CallToolResult::error(vec![ContentBlock::text(
                error.client_message(),
            )]))
        }
    }
}

pub(super) fn router(state: &AppState, config: StreamableHttpServerConfig) -> Router<AppState> {
    let handler = OfficeMcp::new(state.office.clone());
    let service = StreamableHttpService::new(
        move || Ok(handler.clone()),
        Arc::new(NeverSessionManager::default()),
        config,
    );
    Router::new()
        .route_service("/mcp/office", service)
        .route_layer(middleware::from_fn(require_key))
}

/// Every request brings the folder's key. The tools check it with their work.
async fn require_key(mut request: Request<Body>, next: Next) -> Response {
    let Some(key) = bearer(request.headers()).map(|key| FolderKey(key.to_owned())) else {
        return AppError::Unauthorized.into_response();
    };
    request.extensions_mut().insert(key);
    next.run(request).await
}
