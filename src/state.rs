use std::sync::Arc;

use crate::{
    Config, Db,
    auth::AuthService,
    collaboration::{CollaborationRuntime, CollaborationService},
    domain::DomainService,
    files::FileService,
    knowledge::KnowledgeService,
    mcp::client_metadata::ClientDocuments,
    office::OfficeService,
};

/// Shared service configuration for browser handlers, MCP tools and workers.
#[derive(Clone)]
pub struct AppState {
    pub config: Arc<Config>,
    pub db: Db,
    pub auth: AuthService,
    pub domain: DomainService,
    pub files: FileService,
    pub collaboration: CollaborationService,
    pub collaboration_runtime: CollaborationRuntime,
    pub knowledge: KnowledgeService,
    pub office: OfficeService,
    pub(crate) client_documents: Arc<ClientDocuments>,
}

impl AppState {
    pub fn new(config: Config, db: Db) -> Self {
        let collaboration_runtime = CollaborationRuntime::new(db.clone());
        Self {
            auth: AuthService::new(db.clone(), config.password_policy.clone()),
            domain: DomainService::new(db.clone(), config.timezone.clone()),
            files: FileService::new(
                db.clone(),
                config.storage_limit_bytes,
                config.disk_min_free_bytes,
            ),
            collaboration: CollaborationService::new(db.clone()),
            office: OfficeService::new(
                db.clone(),
                config.base_url(),
                config.timezone.clone(),
                collaboration_runtime.shutdown_receiver(),
            ),
            collaboration_runtime,
            knowledge: KnowledgeService::new(db.clone(), config.disk_min_free_bytes),
            client_documents: Arc::new(ClientDocuments::new(config.mcp_client_metadata_documents)),
            config: Arc::new(config),
            db,
        }
    }
}
