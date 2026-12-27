//! Office routes. People use the first group in the browser. The second one is
//! for connected folders: the setup command, and what Claude Code there
//! reports and asks with the folder's key.
use std::convert::Infallible;

use axum::{
    Extension, Json, Router,
    body::{Body, Bytes},
    extract::{DefaultBodyLimit, Path, Request, State},
    http::{HeaderMap, HeaderValue, StatusCode, header},
    middleware::{self, Next},
    response::{
        IntoResponse, Response,
        sse::{Event, KeepAlive, Sse},
    },
    routing::{get, post},
};
use serde::Deserialize;
use serde_json::json;
use tokio_stream::StreamExt;

use super::{
    file_response::{self, Caching, Disposition},
    input::parse_json,
};
use crate::{
    AppError, AppResult, AppState,
    auth::Actor,
    mcp::bearer,
    office::{HookEvent, MAX_LOGO_BYTES, OfficeEvent, OfficePage, SetupView, Waited},
};

/// A report carries what a tool was given, such as a whole file to write.
/// Bigger ones are refused, and the office misses that step.
const REPORT_LIMIT: usize = 16 * 1024 * 1024;

pub(crate) fn router() -> Router<AppState> {
    Router::new()
        .route("/api/projects/{project_id}/office", get(page))
        .route("/api/projects/{project_id}/office/live", get(live))
        .route(
            "/api/projects/{project_id}/office/connections",
            post(connect),
        )
        .route(
            "/api/projects/{project_id}/office/logo",
            get(logo)
                .put(set_logo)
                .delete(remove_logo)
                .layer(DefaultBodyLimit::max(MAX_LOGO_BYTES)),
        )
}

pub(crate) fn folder_router(state: &AppState) -> Router<AppState> {
    Router::new()
        .route("/api/office/setup/{code}", get(setup_script).post(set_up))
        .route("/api/office/connected", post(connected))
        .route("/api/office/wait", post(wait))
        .route(
            "/api/office/hooks",
            post(hook).layer(DefaultBodyLimit::max(REPORT_LIMIT)).layer(
                middleware::from_fn_with_state(state.clone(), require_folder),
            ),
        )
}

async fn page(
    State(state): State<AppState>,
    Extension(actor): Extension<Actor>,
    Path(project_id): Path<String>,
) -> AppResult<Json<OfficePage>> {
    state.office.page(&actor, &project_id).await.map(Json)
}

async fn live(
    State(state): State<AppState>,
    Extension(actor): Extension<Actor>,
    Path(project_id): Path<String>,
    headers: HeaderMap,
) -> AppResult<impl IntoResponse> {
    super::security::require_own_page(&headers)?;
    let events = state.office.live(&actor, &project_id).await?;
    let events = events.map(|event| {
        Ok::<_, Infallible>(match event {
            OfficeEvent::State(state) => Event::default().event("state").data(state),
            OfficeEvent::Moment(moment) => Event::default()
                .event("moment")
                .data(json!(moment).to_string()),
        })
    });
    Ok((
        [
            ("x-accel-buffering", "no"),
            (header::CACHE_CONTROL.as_str(), "no-cache, no-transform"),
        ],
        Sse::new(events).keep_alive(KeepAlive::default()),
    ))
}

async fn connect(
    State(state): State<AppState>,
    Extension(actor): Extension<Actor>,
    Path(project_id): Path<String>,
) -> AppResult<([(header::HeaderName, &'static str); 1], Json<SetupView>)> {
    let setup = state.office.connect(&actor, &project_id).await?;
    Ok(([(header::CACHE_CONTROL, "no-store")], Json(setup)))
}

async fn logo(
    State(state): State<AppState>,
    Extension(actor): Extension<Actor>,
    Path(project_id): Path<String>,
    headers: HeaderMap,
) -> AppResult<Response> {
    file_response::require_safe_destination(&headers)?;
    let logo = state.office.logo(&actor, &project_id).await?;
    let etag = format!("\"{}\"", logo.tag);
    if file_response::validator(&headers).is_some_and(|known| known.contains(&etag)) {
        return Ok(file_response::not_modified(etag));
    }
    file_response::full(
        Body::from(logo.png.clone()),
        logo.png.len() as u64,
        "image/png",
        "logo.png",
        Disposition::Inline,
        Caching::Revalidate(etag),
    )
}

async fn set_logo(
    State(state): State<AppState>,
    Extension(actor): Extension<Actor>,
    Path(project_id): Path<String>,
    bytes: Bytes,
) -> AppResult<Json<serde_json::Value>> {
    let url = state
        .office
        .set_logo(&actor, &project_id, bytes.to_vec())
        .await?;
    Ok(Json(json!({ "logoUrl": url })))
}

async fn remove_logo(
    State(state): State<AppState>,
    Extension(actor): Extension<Actor>,
    Path(project_id): Path<String>,
) -> AppResult<StatusCode> {
    state.office.remove_logo(&actor, &project_id).await?;
    Ok(StatusCode::NO_CONTENT)
}

/// Text that only the caller may keep.
fn secret_text(text: String) -> Response {
    let mut response = text.into_response();
    response
        .headers_mut()
        .insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    response
}

async fn setup_script(
    State(state): State<AppState>,
    Path(code): Path<String>,
) -> AppResult<Response> {
    state.office.setup_script(&code).await.map(secret_text)
}

async fn set_up(
    State(state): State<AppState>,
    Path(code): Path<String>,
    headers: HeaderMap,
) -> AppResult<Response> {
    let old_key = bearer(&headers);
    state.office.set_up(&code, old_key).await.map(secret_text)
}

fn key(headers: &HeaderMap) -> AppResult<&str> {
    bearer(headers).ok_or(AppError::Unauthorized)
}

/// Lets only a connected folder send a report, before any of it is read.
async fn require_folder(
    State(state): State<AppState>,
    request: Request,
    next: Next,
) -> AppResult<Response> {
    state.office.require_folder(key(request.headers())?).await?;
    Ok(next.run(request).await)
}

async fn connected(
    State(state): State<AppState>,
    headers: HeaderMap,
    name: String,
) -> AppResult<StatusCode> {
    state.office.connected(key(&headers)?, &name).await?;
    Ok(StatusCode::NO_CONTENT)
}

/// Takes a report of Claude Code. Its answer is empty, except for the few
/// reports that change what the chat reads.
async fn hook(
    State(state): State<AppState>,
    headers: HeaderMap,
    body: Bytes,
) -> AppResult<Response> {
    let event: HookEvent = parse_json(&body)?;
    Ok(match state.office.hook(key(&headers)?, event).await? {
        Some(answer) => Json(answer).into_response(),
        None => StatusCode::NO_CONTENT.into_response(),
    })
}

#[derive(Deserialize)]
struct Waiting {
    session: String,
    waiter: String,
}

async fn wait(
    State(state): State<AppState>,
    headers: HeaderMap,
    body: Bytes,
) -> AppResult<Response> {
    let input: Waiting = parse_json(&body)?;
    let waited = state
        .office
        .wait(key(&headers)?, &input.session, &input.waiter)
        .await?;
    Ok(match waited {
        Waited::Order(words) => words.into_response(),
        Waited::Nothing => StatusCode::NO_CONTENT.into_response(),
        Waited::Stop => StatusCode::GONE.into_response(),
    })
}
