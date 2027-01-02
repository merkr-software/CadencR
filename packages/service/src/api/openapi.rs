use axum::routing::get;
use axum::{Json, Router};
use serde::Serialize;
use utoipa::OpenApi;

use crate::app_state::AppState;
use crate::domain::agents::claude_code::routes as claude_code_routes;
use crate::domain::agents::codex_profiles::{self, routes as codex_routes};
use crate::domain::agents::discovery::routes as discovery_routes;
use crate::domain::agents::extensions as agent_extensions;
use crate::domain::agents::extensions::routes as agent_extension_routes;
use crate::domain::agents::orchestration_skills::routes as virtual_skills_routes;
use crate::domain::agents::providers::installed::managed::routes as managed_provider_routes;
use crate::domain::agents::providers::installed::routes as installed_provider_routes;
use crate::domain::agents::updates::routes as provider_update_routes;
use crate::domain::custom_actions::models as custom_actions_models;
use crate::domain::custom_actions::routes as custom_actions_routes;
use crate::domain::diff_comments::models as diff_comments_models;
use crate::domain::diff_comments::routes as diff_comments_routes;
use crate::domain::editor::mutation_routes as editor_mutation_routes;
use crate::domain::editor::routes as editor_routes;
use crate::domain::feature_layouts::models as feature_layouts_models;
use crate::domain::feature_layouts::routes as feature_layouts_routes;
use crate::domain::features::archive_routes as features_archive_routes;
use crate::domain::features::draft_attachments as features_draft_attachments;
use crate::domain::features::models as features_models;
use crate::domain::features::provisional::{
    drafts as features_drafts, routes as features_provisional,
};
use crate::domain::features::recent_routes as features_recent_routes;
use crate::domain::features::routes as features_routes;
use crate::domain::features::settings_routes as features_settings_routes;
use crate::domain::goals::models as goals_models;
use crate::domain::goals::routes as goals_routes;
use crate::domain::imports::models as imports_models;
use crate::domain::imports::routes as imports_routes;
use crate::domain::lsp::routes as lsp_routes;
use crate::domain::mesh::models as mesh_models;
use crate::domain::mesh::routes as mesh_routes;
use crate::domain::mesh::{devices as mesh_devices, link_routes as mesh_link_routes};
use crate::domain::neovim::migration as neovim_migration;
use crate::domain::neovim::protocol as neovim_protocol;
use crate::domain::neovim::routes as neovim_routes;
use crate::domain::plugin_bundles::provider::routes as provider_development_routes;
use crate::domain::ports::models as ports_models;
use crate::domain::ports::routes as ports_routes;
use crate::domain::pr_autopilot::models as pr_autopilot_models;
use crate::domain::pr_autopilot::routes as pr_autopilot_routes;
use crate::domain::projects::icon as projects_icon;
use crate::domain::projects::models as projects_models;
use crate::domain::projects::routes as projects_routes;
use crate::domain::prompt_queue::routes as prompt_queue_routes;
use crate::domain::prompt_queue::store as prompt_queue_store;
use crate::domain::push::models as push_models;
use crate::domain::push::routes as push_routes;
use crate::domain::quotas::models as quotas_models;
use crate::domain::quotas::routes as quotas_routes;
use crate::domain::remote::models as remote_models;
use crate::domain::remote::routes as remote_routes;
use crate::domain::resources::models as resources_models;
use crate::domain::resources::routes as resources_routes;
use crate::domain::restart_continuations::routes as restart_routes;
use crate::domain::schedules::models as schedules_models;
use crate::domain::schedules::recurrence as schedules_recurrence;
use crate::domain::schedules::routes as schedules_routes;
use crate::domain::sessions::activity_digest as sessions_activity_digest;
use crate::domain::sessions::conversation_images as sessions_conversation_images;
use crate::domain::sessions::models as sessions_models;
use crate::domain::sessions::prompt_index as sessions_prompt_index;
use crate::domain::sessions::routes as sessions_routes;
use crate::domain::sessions::todo_models as session_todo_models;
use crate::domain::terminal::alacritty_config as terminal_alacritty_config;
use crate::domain::terminal::routes as terminal_routes;
use crate::domain::themes::chrome as themes_chrome;
use crate::domain::themes::models as themes_models;
use crate::domain::themes::routes as themes_routes;
use crate::domain::usage_stats::health as usage_stats_health;
use crate::domain::usage_stats::models as usage_stats_models;
use crate::domain::usage_stats::routes as usage_stats_routes;
use crate::domain::workspace::models as workspace_models;
use crate::domain::workspace::routes as workspace_routes;
use crate::domain::ws_session::auto_name::routes as auto_name_routes;
use crate::domain::ws_session::control_routes as ws_control_routes;
use crate::domain::ws_session::protocol as ws_protocol;
use crate::domain::ws_session::routes as ws_routes;

#[derive(OpenApi)]
#[openapi(
    info(title = "Cadencr Service API", version = "0.1.0"),
    paths(
        health,
        crate::domain::telemetry::routes::get_preferences,
        crate::domain::telemetry::routes::put_preferences,
        crate::domain::telemetry::routes::reset_identity,
        crate::domain::telemetry::routes::ingest_diagnostic,
        crate::domain::telemetry::routes::activity,
        crate::domain::telemetry::routes::feature_use,
        openapi_spec,
        restart_routes::get_active_close_work,
        restart_routes::stop_live_work,
        editor_routes::read_file_handler,
        editor_routes::resolve_editor_path_handler,
        // `read-image` and `diff-image` are intentionally NOT exposed to orval: their responses
        // is a binary blob that the OpenAPI spec can't usefully describe,
        // so the generated react-query hook would just take a `customInstance<unknown>`
        // round-trip. The frontend calls the endpoint directly via Axios instead.
        editor_routes::write_file_handler,
        crate::domain::editor::format::format_handler,
        editor_routes::tree_handler,
        editor_routes::tree_all_handler,
        editor_routes::tree_count_handler,
        editor_routes::content_search_handler,
        editor_routes::search_handler,
        editor_mutation_routes::create_editor_file_handler,
        editor_mutation_routes::create_editor_folder_handler,
        editor_mutation_routes::rename_editor_path_handler,
        editor_mutation_routes::move_editor_path_handler,
        editor_mutation_routes::trash_editor_path_handler,
        editor_mutation_routes::get_editor_root_handler,
        workspace_routes::list_settings_handler,
        workspace_routes::get_setting_handler,
        workspace_routes::set_setting_handler,
        workspace_routes::set_workspace_settings_batch_handler,
        workspace_routes::get_settings_file_handler,
        workspace_routes::put_settings_file_handler,
        workspace_routes::set_model_setting_handler,
        workspace_routes::set_provider_setting_handler,
        auto_name_routes::get_auto_name_prompt_handler,
        projects_routes::list_projects_handler,
        projects_routes::create_project_handler,
        projects_routes::delete_project_handler,
        projects_routes::update_project_handler,
        projects_routes::get_project_publication_readiness_handler,
        crate::domain::projects::publication_package::prepare_publication_package_handler,
        crate::domain::projects::publication_release::preview_publication_release_handler,
        crate::domain::projects::publication_release::publish_publication_release_handler,
        crate::domain::projects::publication_operations::routes::get_publication_operation_handler,
        crate::domain::projects::publication_operations::routes::list_publication_operations_handler,
        crate::domain::projects::publication_release::contribution::prepare_publication_contribution_handler,
        crate::domain::projects::publication_release::registry::preview_publication_registry_handler,
        crate::domain::projects::publication_release::registry::submit_publication_registry_handler,
        projects_routes::get_project_settings_handler,
        projects_routes::set_project_setting_handler,
        projects_routes::get_project_settings_file_handler,
        projects_routes::put_project_settings_file_handler,
        projects_icon::scan_project_icons_handler,
        crate::domain::projects::clone::routes::get_project_by_origin_handler,
        crate::domain::projects::clone::routes::get_portable_settings_handler,
        crate::domain::projects::clone::routes::clone_project_handler,
        crate::domain::projects::clone::routes::get_clone_job_handler,
        crate::domain::projects::clone::routes::cancel_clone_job_handler,
        features_routes::list_features_handler,
        features_routes::list_feature_activity_handler,
        features_routes::get_archived_feature_count_handler,
        features_routes::list_feature_labels_handler,
        ports_routes::list_feature_ports_handler,
        resources_routes::list_feature_resources_handler,
        features_routes::list_pinned_features_handler,
        features_recent_routes::list_recent_features_handler,
        features_recent_routes::list_active_features_handler,
        crate::domain::search::routes::list_conversation_index_handler,
        crate::domain::search::routes::search_messages_handler,
        features_routes::create_feature_handler,
        features_routes::get_feature_handler,
        crate::domain::features::launch_key::get_feature_by_launch_key_handler,
        crate::domain::features::launch_key::discard_unused_launch_handler,
        crate::domain::features::by_uuid::get_feature_by_uuid_handler,
        features_routes::delete_feature_handler,
        features_routes::update_feature_title_handler,
        features_routes::update_feature_status_handler,
        features_archive_routes::archive_preview_handler,
        features_archive_routes::archive_feature_handler,
        features_archive_routes::archive_project_sessions_handler,
        crate::domain::features::archive_cleanup::routes::get_archive_cleanup_handler,
        crate::domain::features::archive_cleanup::routes::retry_archive_cleanup_handler,
        crate::domain::features::archive_cleanup::routes::list_archive_cleanups_handler,
        features_routes::update_feature_label_handler,
        features_routes::update_feature_pinned_handler,
        features_routes::is_empty_handler,
        features_provisional::list_feature_drafts_handler,
        features_provisional::change_feature_project_handler,
        features_provisional::discard_empty_feature_handler,
        features_draft_attachments::list_draft_attachments_handler,
        features_draft_attachments::get_draft_attachment_handler,
        features_draft_attachments::save_draft_attachment_handler,
        features_draft_attachments::delete_draft_attachment_handler,
        features_settings_routes::get_feature_settings_handler,
        features_settings_routes::set_feature_setting_handler,
        features_settings_routes::set_feature_model_setting_handler,
        features_settings_routes::set_feature_provider_setting_handler,
        features_routes::get_working_dir_handler,
        crate::domain::mcp::control::gate_routes::get_pending_gate_handler,
        crate::domain::mcp::control::gate_routes::respond_gate_handler,
        auto_name_routes::auto_name_feature_handler,
        crate::domain::pull_request_text::draft_pull_request_text_handler,
        custom_actions_routes::list_actions_handler,
        custom_actions_routes::create_action_handler,
        custom_actions_routes::update_action_handler,
        custom_actions_routes::reorder_custom_actions_handler,
        custom_actions_routes::delete_action_handler,
        custom_actions_routes::list_variables_handler,
        custom_actions_routes::set_variable_handler,
        custom_actions_routes::run_action_handler,
        custom_actions_routes::resolve_command_handler,
        custom_actions_routes::list_runs_handler,
        custom_actions_routes::cancel_run_handler,
        quotas_routes::get_account_quota_handler,
        quotas_routes::refresh_account_quota_handler,
        quotas_routes::get_quota_pause_handler,
        quotas_routes::schedule_quota_resume_handler,
        quotas_routes::dismiss_quota_pause_handler,
        pr_autopilot_routes::list_pr_autopilots_handler,
        pr_autopilot_routes::enable_pr_autopilot_handler,
        pr_autopilot_routes::stop_pr_autopilot_handler,
        pr_autopilot_routes::resume_pr_autopilot_handler,
        goals_routes::get_session_goal_handler,
        goals_routes::act_on_session_goal_handler,
        schedules_routes::list_schedules_handler,
        schedules_routes::create_schedule_handler,
        schedules_routes::update_schedule_handler,
        schedules_routes::delete_schedule_handler,
        schedules_routes::set_schedule_enabled_handler,
        schedules_routes::run_schedule_handler,
        ws_routes::get_prompt_commands,
        ws_control_routes::interrupt_agent_session,
        ws_control_routes::suspend_agent_session,
        virtual_skills_routes::list_virtual_skills,
        feature_layouts_routes::list_layouts_handler,
        feature_layouts_routes::create_layout_handler,
        feature_layouts_routes::update_layout_handler,
        feature_layouts_routes::delete_layout_handler,
        feature_layouts_routes::set_default_layout_handler,
        crate::domain::mcp::control::side_question::ask_session_side_question,
        crate::domain::ui_asks::routes::list_feature_ui_asks,
        crate::domain::ui_asks::routes::answer_feature_ui_ask,
        crate::domain::visual_artifacts::routes::get_visual_version,
        crate::domain::conversation_objects::routes::list_feature_objects,
        prompt_queue_routes::list_session_prompt_queue,
        prompt_queue_routes::enqueue_session_prompt,
        prompt_queue_routes::update_session_queued_prompt,
        prompt_queue_routes::delete_session_queued_prompt,
        prompt_queue_routes::send_session_queued_prompt_now,
        crate::domain::subagents::routes::list_feature_subagents,
        diff_comments_routes::list_diff_comments_handler,
        diff_comments_routes::create_diff_comment_handler,
        diff_comments_routes::update_diff_comment_handler,
        diff_comments_routes::delete_diff_comment_handler,
        diff_comments_routes::delete_pending_diff_comments_handler,
        diff_comments_routes::list_diff_viewed_handler,
        diff_comments_routes::mark_diff_viewed_handler,
        diff_comments_routes::unmark_diff_viewed_handler,
        sessions_routes::get_sessions_handler,
        sessions_routes::list_conversation_references_handler,
        sessions_routes::get_feature_agent_state_handler,
        sessions_routes::get_agent_activity_digest_handler,
        sessions_routes::list_session_prompts_handler,
        sessions_routes::list_conversation_images_handler,
        sessions_routes::refresh_session_handler,
        sessions_routes::get_message_full_content_handler,
        sessions_routes::get_message_preview_handler,
        sessions_routes::get_feature_row_summary_handler,
        sessions_routes::get_feature_row_details_handler,
        terminal_routes::list_terminal_sessions_handler,
        terminal_routes::kill_terminal_sessions_handler,
        terminal_routes::alacritty_config_route,
        super::get_agent_catalog,
        super::get_agent_profiles,
        codex_routes::list_profiles_handler,
        codex_routes::create_profile_handler,
        codex_routes::update_profile_handler,
        codex_routes::delete_profile_handler,
        codex_routes::set_active_profile_handler,
        codex_routes::validate_profile_handler,
        super::get_agent_selection,
        discovery_routes::binary_discovery_handler,
        provider_update_routes::get_provider_updates,
        provider_update_routes::check_provider_updates,
        provider_update_routes::update_provider,
        agent_extension_routes::list_extension_clis,
        agent_extension_routes::search_mcp_registry,
        agent_extension_routes::get_mcp_registry_server,
        agent_extension_routes::list_installed_mcp_servers,
        agent_extension_routes::get_mcp_server_icons,
        agent_extension_routes::install_mcp_server,
        agent_extension_routes::remove_mcp_server,
        agent_extension_routes::update_mcp_server,
        agent_extension_routes::list_skills,
        agent_extension_routes::install_skill,
        agent_extension_routes::remove_skill,
        agent_extension_routes::update_skill,
        provider_development_routes::create_provider_workspace_handler,
        installed_provider_routes::installed_providers_handler,
        installed_provider_routes::install_provider_handler,
        installed_provider_routes::set_provider_enabled_handler,
        installed_provider_routes::remove_provider_handler,
        managed_provider_routes::inventory_handler,
        managed_provider_routes::install_handler,
        managed_provider_routes::update_handler,
        managed_provider_routes::rollback_handler,
        managed_provider_routes::enabled_handler,
        managed_provider_routes::remove_handler,
        managed_provider_routes::refresh_blocklist_handler,
        managed_provider_routes::catalog_handler,
        managed_provider_routes::refresh_catalog_handler,
        claude_code_routes::list_profiles_handler,
        claude_code_routes::upsert_profile_handler,
        claude_code_routes::delete_profile_handler,
        claude_code_routes::set_active_profile_handler,
        claude_code_routes::list_custom_models_handler,
        claude_code_routes::upsert_custom_model_handler,
        claude_code_routes::delete_custom_model_handler,
        lsp_routes::open_session_handler,
        lsp_routes::list_servers_handler,
        crate::domain::lsp::marketplace_routes::lsp_catalog_handler,
        crate::domain::lsp::marketplace_routes::install_lsp_handler,
        crate::domain::lsp::marketplace_routes::update_lsp_handler,
        crate::domain::lsp::marketplace_routes::remove_lsp_handler,
        crate::domain::lsp::selection::resolve_handler,
        usage_stats_routes::get_usage_stats_handler,
        usage_stats_routes::dismiss_usage_recording_issue_handler,
        crate::domain::maintenance::routes::run_archived_cleanup_handler,
        crate::domain::lsp::root::lsp_root_handler,
        imports_routes::list_import_providers_handler,
        imports_routes::list_provider_conversations_handler,
        imports_routes::start_provider_import_handler,
        imports_routes::get_import_job_handler,
        mesh_routes::get_self_node,
        mesh_routes::update_self_node,
        mesh_routes::refresh_self_capabilities,
        mesh_link_routes::list_mesh_nodes,
        mesh_link_routes::get_device_bundle,
        mesh_link_routes::create_machine_pairing_code,
        mesh_link_routes::pair_machine,
        mesh_link_routes::unpair_machine,
        mesh_link_routes::sync_mesh_now,
        crate::domain::mcp::control::mesh_follow::list_remote_follows,
        crate::domain::mesh::placement_routes::place_task,
        crate::domain::mesh::launch_queue::routes::list_launches,
        crate::domain::mesh::launch_queue::routes::enqueue_launch,
        crate::domain::mesh::launch_queue::routes::cancel_launch,
        crate::domain::mesh::launch_queue::routes::retry_launch,
        crate::domain::mesh::launch_origin::get_launch_origin,
        remote_routes::status_handler,
        remote_routes::browser_origins_handler,
        remote_routes::enable_handler,
        remote_routes::disable_handler,
        remote_routes::pairing_code_handler,
        remote_routes::revoke_handler,
        remote_routes::set_tunnel_host_handler,
        remote_routes::pair_handler,
        crate::domain::marketplace::trust::get_marketplace_trust,
        crate::domain::marketplace::trust::set_aside_marketplace_trust,
        crate::domain::marketplace::media::routes::get_marketplace_listing_media,
        crate::domain::themes::managed::routes::get_managed_themes,
        crate::domain::themes::managed::routes::get_managed_theme_catalog,
        crate::domain::themes::managed::routes::refresh_managed_theme_catalog,
        crate::domain::themes::managed::routes::install_managed_theme,
        crate::domain::themes::managed::routes::preview_managed_theme_package,
        crate::domain::themes::managed::routes::apply_managed_theme,
        crate::domain::themes::managed::routes::update_managed_theme,
        crate::domain::themes::managed::routes::remove_managed_theme,
        crate::domain::themes::managed::routes::duplicate_managed_theme,
        themes_routes::list_themes_handler,
        themes_routes::create_theme_handler,
        themes_routes::delete_theme_handler,
        themes_routes::theme_workspace_handler,
        crate::domain::plugin_tabs::managed::routes::get_managed_tabs,
        crate::domain::plugin_tabs::managed::routes::get_managed_tab_catalog,
        crate::domain::plugin_tabs::managed::routes::refresh_managed_tab_catalog,
        crate::domain::plugin_tabs::managed::routes::get_managed_tab_policy,
        crate::domain::plugin_tabs::managed::routes::install_managed_tab,
        crate::domain::plugin_tabs::managed::routes::update_managed_tab,
        crate::domain::plugin_tabs::managed::routes::remove_managed_tab,
        crate::domain::plugin_tabs::managed::routes::discard_managed_tab_update,
        crate::domain::plugin_tabs::routes::plugin_tab_list_handler,
        crate::domain::plugin_tabs::routes::plugin_tab_get_handler,
        crate::domain::plugin_tabs::routes::plugin_tab_set_enablement_handler,
        crate::domain::plugin_tabs::routes::plugin_tab_consent_handler,
        crate::domain::plugin_tabs::routes::plugin_tab_get_configuration_handler,
        crate::domain::plugin_tabs::routes::plugin_tab_put_configuration_handler,
        crate::domain::plugin_tabs::routes::plugin_tab_authoring_handler,
        crate::domain::plugin_tabs::routes::plugin_tab_workspace_handler,
        crate::domain::plugin_tabs::plugin_routes::plugin_tab_create_grant_handler,
        crate::domain::plugin_tabs::page_routes::plugin_tab_create_page_grant_handler,
        crate::domain::plugin_tabs::page_routes::plugin_page_projects_handler,
        crate::domain::plugin_tabs::page_issues::plugin_page_issues_handler,
        crate::domain::plugin_tabs::page_issues::plugin_page_issue_handler,
        crate::domain::plugin_tabs::page_issues::plugin_page_issue_comments_handler,
        crate::domain::plugin_tabs::page_issues::plugin_page_issue_comment_handler,
        crate::domain::plugin_tabs::page_issues::plugin_page_issue_state_handler,
        crate::domain::plugin_tabs::page_issues::plugin_page_issue_image_handler,
        crate::domain::plugin_tabs::page_pulls::plugin_page_pulls_handler,
        crate::domain::plugin_tabs::page_pulls::plugin_page_pull_handler,
        crate::domain::plugin_tabs::page_pulls::plugin_page_pull_discussion_handler,
        crate::domain::plugin_tabs::page_pulls::plugin_page_pull_files_handler,
        crate::domain::plugin_tabs::page_pulls::plugin_page_pull_file_handler,
        crate::domain::plugin_tabs::page_pulls::plugin_page_pull_image_handler,
        crate::domain::plugin_tabs::page_pulls::plugin_page_pull_merge_status_handler,
        crate::domain::plugin_tabs::page_pulls::plugin_page_pull_findings_handler,
        crate::domain::plugin_tabs::page_pulls::plugin_page_pull_finding_handler,
        crate::domain::plugin_tabs::page_pulls::plugin_page_avatar_handler,
        crate::domain::plugin_tabs::page_pulls::plugin_page_conversations_handler,
        crate::domain::plugin_tabs::page_pull_writes::plugin_page_pull_review_handler,
        crate::domain::plugin_tabs::page_pull_writes::plugin_page_pull_comment_handler,
        crate::domain::plugin_tabs::page_pull_writes::plugin_page_pull_reply_handler,
        crate::domain::plugin_tabs::page_pull_writes::plugin_page_pull_resolved_handler,
        crate::domain::plugin_tabs::page_pull_writes::plugin_page_pull_state_handler,
        crate::domain::plugin_tabs::page_pull_writes::plugin_page_pull_merge_handler,
        crate::domain::plugin_tabs::page_pull_writes::plugin_page_pull_cancel_merge_handler,
        crate::domain::forge_conversations::routes::link_forge_conversation_handler,
        crate::domain::plugin_tabs::process_routes::plugin_page_self_processes_handler,
        crate::domain::plugin_tabs::process_routes::plugin_page_start_process_handler,
        crate::domain::plugin_tabs::process_routes::plugin_page_self_stop_process_handler,
        crate::domain::plugin_tabs::process_routes::plugin_page_processes_handler,
        crate::domain::plugin_tabs::process_routes::plugin_page_stop_process_handler,
        crate::domain::plugin_tabs::plugin_routes::plugin_tab_revoke_current_grant_handler,
        crate::domain::plugin_tabs::plugin_routes::plugin_tab_self_configuration_handler,
        crate::domain::plugin_tabs::plugin_routes::plugin_tab_self_storage_list_handler,
        crate::domain::plugin_tabs::plugin_routes::plugin_tab_self_storage_get_handler,
        crate::domain::plugin_tabs::plugin_routes::plugin_tab_self_storage_put_handler,
        crate::domain::plugin_tabs::plugin_routes::plugin_tab_self_storage_delete_handler,
        crate::domain::plugin_tabs::plugin_routes::plugin_tab_self_net_fetch_handler,
        crate::domain::plugin_tabs::runtime_routes::plugin_tab_self_exec_handler,
        crate::domain::plugin_tabs::runtime_routes::plugin_tab_self_backend_handler,
        crate::domain::plugin_tabs::runtime_routes::plugin_tab_activity_handler,
        crate::domain::plugin_tabs::runtime_routes::plugin_tab_stop_backend_handler,
        crate::domain::plugin_tabs::runtime_routes::plugin_tab_renew_presence_handler,
        crate::domain::plugin_tabs::runtime_routes::plugin_tab_release_presence_handler,
        crate::domain::plugin_tabs::indicator_routes::plugin_indicators_handler,
        crate::domain::plugin_bundles::routes::plugin_bundle_list_handler,
        crate::domain::plugin_bundles::routes::plugin_bundle_create_handler,
        crate::domain::plugin_bundles::routes::plugin_bundle_workspace_handler,
        crate::domain::plugin_bundles::routes::plugin_bundle_register_provider_handler,
        crate::domain::plugin_tabs::indicator_routes::plugin_tab_self_set_indicators_handler,
        crate::domain::plugin_tabs::indicator_routes::plugin_tab_close_indicators_handler,
        push_routes::vapid_key_handler,
        push_routes::subscribe_handler,
        push_routes::unsubscribe_handler,
        neovim_routes::start_route,
        neovim_routes::open_file_route,
        neovim_migration::migration_status_route,
        neovim_migration::migrate_to_plugin_route,
    ),
    components(schemas(
        crate::domain::telemetry::models::TelemetryConsent,
        crate::domain::telemetry::models::TelemetryPreferences,
        crate::domain::telemetry::models::DeliveryStatus,
        crate::shared::service_log::ServiceLogStatus,
        crate::shared::service_log::ServiceLogOffReason,
        crate::shared::diagnostics::DiagnosticReport,
        crate::domain::telemetry::FeatureUse,
        crate::domain::telemetry::TrackedFeature,
        crate::shared::diagnostics::DiagnosticCategory,
        crate::shared::diagnostics::DiagnosticFrame,
        prompt_queue_store::QueuedPrompt,
        prompt_queue_store::QueuedPromptStatus,
        crate::domain::subagents::SubagentRun,
        crate::domain::subagents::SubagentRunStatus,
        crate::domain::mcp::control::side_question::SideQuestionRequest,
        crate::domain::mcp::control::side_question::SideQuestionResponse,
        crate::domain::ui_asks::UiAskDto,
        crate::domain::ui_asks::UiAskAnswerRequest,
        crate::domain::ui_asks::UiAskOutcome,
        crate::domain::visual_artifacts::VisualVersionDto,
        crate::domain::conversation_objects::AskStatus,
        crate::domain::conversation_objects::ConversationObject,
        crate::domain::conversation_objects::ConversationObjects,
        crate::domain::conversation_objects::WidgetAnswer,
        prompt_queue_routes::EnqueuePromptRequest,
        prompt_queue_routes::QueuePromptRequest,
        prompt_queue_routes::PromptQueueOkResponse,
        HealthResponse,
        crate::domain::marketplace::trust::MarketplaceTrustStatus,
        crate::domain::marketplace::trust::MarketplaceTrustState,
        crate::domain::marketplace::trust::MarketplaceTrustRecovery,
        crate::domain::agents::providers::installed::managed::mixed_catalog::SignedMixedCatalog,
        crate::domain::agents::providers::installed::managed::mixed_catalog::MixedCatalogPayload,
        crate::domain::themes::managed::models::InstallManagedThemeRequest,
        crate::domain::themes::managed::models::ManagedThemeInventoryEntry,
        crate::domain::themes::managed::models::RemoveManagedThemeRequest,
        crate::domain::themes::managed::models::RemoveManagedThemeResponse,
        crate::domain::themes::managed::models::DuplicateManagedThemeRequest,
        crate::domain::themes::managed::models::ManagedThemeDuplicateResponse,
        crate::domain::marketplace::models::ManagedThemeCatalogResponse,
        crate::domain::agents::providers::installed::managed::mixed_catalog::TabVersionUnavailable,
        themes_models::UserTheme,
        themes_models::ThemeDocument,
        themes_models::ThemeAppearance,
        themes_chrome::ThemeChrome,
        themes_chrome::ThemeChassis,
        themes_chrome::ThemeTabs,
        themes_chrome::ThemeTexture,
        themes_chrome::ThemeHalo,
        themes_chrome::ThemeGrain,
        themes_chrome::ThemeImage,
        themes_chrome::ThemeBlend,
        themes_chrome::ThemeImageFit,
        themes_models::ThemeIssue,
        themes_models::XtermPalette,
        themes_models::CreateThemeRequest,
        themes_models::CreateThemeResponse,
        themes_models::DeleteThemeResponse,
        crate::domain::themes::workspace::ThemeWorkspace,
        crate::domain::plugin_tabs::managed::InstallManagedTabRequest,
        crate::domain::plugin_tabs::managed::ManagedTabInventoryEntry,
        crate::domain::plugin_tabs::managed::policy::ManagedTabPolicyStatus,
        crate::domain::plugin_tabs::managed::policy::PolicyFreshness,
        crate::domain::plugin_tabs::models::PluginTabSummary,
        crate::domain::plugin_tabs::models::PluginTabNetwork,
        crate::domain::plugin_tabs::models::PluginTabNewAccess,
        crate::domain::plugin_tabs::models::PluginTabSecretOrigin,
        crate::domain::plugin_tabs::models::PluginTabStatus,
        crate::domain::plugin_tabs::models::PluginTabEnablement,
        crate::domain::plugin_tabs::models::PluginTabProjectOverride,
        crate::domain::plugin_tabs::models::SetPluginTabEnablementRequest,
        crate::domain::plugin_tabs::models::PluginTabConsentRequest,
        crate::domain::plugin_tabs::models::PluginTabConfiguration,
        crate::domain::plugin_tabs::models::PutPluginTabConfigurationRequest,
        crate::domain::plugin_tabs::models::CreatePluginTabRequest,
        crate::domain::plugin_tabs::models::PluginTabWorkspace,
        crate::domain::plugin_tabs::models::CreatePluginTabGrantRequest,
        crate::domain::plugin_tabs::models::PluginTabGrant,
        crate::domain::plugin_tabs::models::TabConfigField,
        crate::domain::plugin_tabs::models::TabShortcut,
        crate::domain::plugin_tabs::models::TabConfigFieldType,
        crate::domain::plugin_tabs::models::TabConfigScope,
        crate::domain::plugin_tabs::models::TabIssue,
        crate::domain::plugin_tabs::models::TabIssueCode,
        crate::domain::plugin_tabs::models::TabAccessLevel,
        crate::domain::plugin_tabs::models::TabCommand,
        crate::domain::plugin_tabs::models::TabBackend,
        crate::domain::plugin_tabs::models::TabEditorContribution,
        crate::domain::plugin_tabs::models::TabPageContribution,
        crate::domain::plugin_tabs::page_routes::PluginPageProject,
        crate::domain::plugin_tabs::page_routes::PluginPageRepository,
        crate::domain::plugin_tabs::page_issues::PluginIssue,
        crate::domain::plugin_tabs::page_issues::PluginIssueDetail,
        crate::domain::plugin_tabs::page_forge::PluginCommentText,
        crate::domain::plugin_tabs::page_forge::PluginForgeImage,
        crate::domain::plugin_tabs::page_issues::PluginComment,
        crate::domain::plugin_tabs::page_issues::PluginComments,
        crate::domain::plugin_tabs::page_issues::PluginIssueStateChange,
        crate::domain::plugin_tabs::page_pulls::PluginFindingChange,
        crate::domain::plugin_tabs::page_pull_writes::PluginPullChange,
        crate::domain::plugin_tabs::page_pull_writes::PluginThreadReply,
        crate::domain::plugin_tabs::page_pull_writes::PluginThreadResolution,
        crate::domain::git::forge::pulls::FileStatus,
        crate::domain::git::forge::pulls::LineComment,
        crate::domain::git::forge::pulls::Pull,
        crate::domain::git::forge::pulls::PullChange,
        crate::domain::git::forge::pulls::PullCommit,
        crate::domain::git::forge::pulls::PullDetail,
        crate::domain::git::forge::pulls::PullDiscussion,
        crate::domain::git::forge::pulls::PullFile,
        crate::domain::git::forge::pulls::PullFileText,
        crate::domain::git::forge::pulls::PullFiles,
        crate::domain::git::forge::pulls::PullPage,
        crate::domain::git::forge::pulls::PullReview,
        crate::domain::git::forge::pulls::PullReviewer,
        crate::domain::git::forge::pulls::PullReviewState,
        crate::domain::git::forge::pulls::PullThread,
        crate::domain::git::forge::pulls::PullViewer,
        crate::domain::git::forge::pulls::PullViewerReview,
        crate::domain::git::forge::pulls::ReviewEvent,
        crate::domain::git::forge::pulls::ReviewSubmission,
        crate::domain::git::forge::merging::MergeChoice,
        crate::domain::forge_conversations::ConversationActivity,
        crate::domain::forge_conversations::Finding,
        crate::domain::forge_conversations::FindingSeverity,
        crate::domain::forge_conversations::FindingStatus,
        crate::domain::forge_conversations::ForgeConversation,
        crate::domain::forge_conversations::ForgeConversationLink,
        crate::domain::forge_conversations::Purpose,
        crate::domain::forge_conversations::SubjectKind,
        crate::domain::plugin_tabs::page_issues::PluginIssueLabel,
        crate::domain::plugin_tabs::page_issues::PluginIssuePage,
        crate::domain::plugin_tabs::page_issues::PluginIssueState,
        crate::domain::plugin_tabs::page_issues::PluginIssueUser,
        crate::domain::plugin_tabs::models::PluginTabBackendAvailability,
        crate::domain::plugin_tabs::models::PluginTabPendingUpdate,
        crate::domain::plugin_tabs::models::PluginTabBackendBinary,
        crate::domain::plugin_tabs::models::TabPlatform,
        crate::domain::plugin_tabs::indicator_routes::PluginIndicatorList,
        crate::domain::plugin_bundles::models::CreatePluginBundleRequest,
        crate::domain::plugin_bundles::models::PluginBundleWorkspace,
        crate::domain::plugin_bundles::models::PluginBundleSummary,
        crate::domain::plugin_bundles::models::PluginBundleMember,
        crate::domain::plugin_bundles::models::PluginBundleMemberState,
        cadencr_plugin_core::plugin::PluginIssue,
        cadencr_plugin_core::plugin::PluginIssueCode,
        cadencr_plugin_core::plugin::PluginMemberKind,
        crate::domain::plugin_tabs::indicator_routes::PluginIndicatorSource,
        crate::domain::plugin_tabs::indicator_routes::SetPluginIndicatorsRequest,
        crate::domain::plugin_tabs::indicators::PluginIndicator,
        crate::domain::plugin_tabs::indicators::PluginIndicatorIcon,
        crate::domain::plugin_tabs::indicators::PluginIndicatorTone,
        crate::domain::plugin_tabs::indicators::PluginTabIndicators,
        crate::domain::plugin_tabs::exec::PluginExecRequest,
        crate::domain::plugin_tabs::exec::PluginExecResult,
        crate::domain::plugin_tabs::backend::models::PluginBackendRequest,
        crate::domain::plugin_tabs::backend::models::PluginBackendResponse,
        crate::domain::plugin_tabs::backend::models::PluginBackendCallError,
        crate::domain::plugin_tabs::backend::models::PluginTabBackendState,
        crate::domain::plugin_tabs::backend::models::PluginTabBackendStatus,
        crate::domain::plugin_tabs::activity::PluginTabExecRecord,
        crate::domain::plugin_tabs::activity::PluginTabExecOutcome,
        crate::domain::plugin_tabs::runtime_routes::PluginTabActivity,
        crate::domain::plugin_tabs::runtime_routes::PluginTabPresenceRequest,
        crate::domain::agents::runtime::AgentCatalogResponse,
        crate::domain::agents::runtime::ProviderCatalogResponseEntry,
        crate::domain::agents::adapter::ReadOnlyGuarantee,
        crate::domain::agents::runtime::ProviderProfileCapability,
        crate::domain::agents::runtime::ProviderResumeCommand,
        crate::domain::agents::runtime::ProviderPromptCapabilities,
        crate::domain::agents::runtime::ProviderProfileEntry,
        crate::domain::agents::runtime::ProviderProfilesResponse,
        crate::domain::agents::adapter::RuntimeConfigOverrides,
        crate::domain::agents::adapter::RuntimeEffectiveConfig,
        codex_profiles::CodexProfileView,
        codex_profiles::ProfileDraft,
        codex_profiles::ProfileUpdate,
        codex_profiles::ValidationResult,
        codex_routes::ProfilesResponse,
        codex_routes::SetActiveProfileRequest,
        codex_routes::SuccessResponse,
        crate::domain::agents::runtime::ProviderOrigin,
        crate::domain::agents::runtime::ProviderCatalogEntry,
        crate::domain::agents::runtime::ModelCatalogEntry,
        crate::domain::agents::runtime::ProviderStatus,
        discovery_routes::BinaryDiscoveryResponse,
        discovery_routes::ProviderDiscovery,
        discovery_routes::DiscoveredCandidate,
        discovery_routes::DiscoveredSource,
        crate::domain::agents::updates::ProviderUpdatesResponse,
        agent_extensions::ExtensionClisResponse,
        agent_extensions::ExtensionCliSummary,
        agent_extensions::ExtensionSupport,
        agent_extensions::McpTransport,
        agent_extensions::McpRegistryPage,
        agent_extensions::McpRegistryServer,
        agent_extensions::McpIcon,
        agent_extensions::McpIconTheme,
        agent_extensions::McpServerIcons,
        agent_extensions::McpInstallOption,
        agent_extensions::McpInput,
        agent_extensions::McpInputKind,
        agent_extensions::McpInventoryResponse,
        agent_extensions::McpListing,
        agent_extensions::McpInstallation,
        agent_extensions::CliMcpServer,
        agent_extensions::McpPackageRef,
        agent_extensions::McpInstallRequest,
        agent_extensions::McpServerRequest,
        agent_extension_routes::McpUpdateResponse,
        agent_extension_routes::SkillCatalogFilter,
        agent_extensions::ExtensionCliError,
        agent_extensions::SkillCatalogResponse,
        agent_extensions::SkillListing,
        agent_extensions::SkillOffer,
        agent_extensions::InstalledSkill,
        agent_extensions::SkillSource,
        agent_extensions::SkillRequest,
        crate::domain::agents::updates::ProviderUpdateStatus,
        crate::domain::agents::updates::ProviderUpdateState,
        crate::domain::agents::updates::ProviderUpdateActivity,
        crate::domain::agents::updates::ProviderUpdateEvent,
        crate::domain::agents::updates::ProviderUpdateOutcome,
        crate::domain::agents::updates::ProviderUpdateRequest,
        crate::domain::restart_continuations::RestartContinuationReport,
        restart_routes::ActiveCloseWork,
        restart_routes::DesktopQuitRequest,
        crate::domain::restart_continuations::RestartContinuationEntry,
        crate::domain::restart_continuations::RestartContinuationOutcome,
        crate::domain::plugin_bundles::provider::CreateProviderWorkspaceRequest,
        crate::domain::plugin_bundles::provider::ProviderWorkspace,
        installed_provider_routes::InstalledProvidersResponse,
        installed_provider_routes::InstalledProviderEntry,
        installed_provider_routes::InstalledProviderRejection,
        installed_provider_routes::SetInstalledProviderEnabledRequest,
        installed_provider_routes::InstalledProviderMutationResponse,
        managed_provider_routes::InstallManagedProviderRequest,
        managed_provider_routes::UpdateManagedProviderRequest,
        managed_provider_routes::RollbackManagedProviderRequest,
        managed_provider_routes::SetManagedProviderEnabledRequest,
        managed_provider_routes::RefreshManagedBlocklistResponse,
        crate::domain::agents::providers::installed::managed::catalog::ManagedCatalogResponse,
        crate::domain::agents::providers::installed::managed::catalog::ManagedCatalogCacheStatus,
        crate::domain::agents::providers::installed::managed::service::ManagedProvidersInventory,
        crate::domain::agents::providers::installed::managed::service::ManagedBlocklistInventory,
        crate::domain::agents::providers::installed::managed::service::ManagedBlocklistCacheStatus,
        crate::domain::agents::providers::installed::managed::service::ManagedBlocklistRefreshInventory,
        crate::domain::agents::providers::installed::managed::service::ManagedBlocklistRefreshOutcome,
        crate::domain::agents::providers::installed::managed::service::ManagedTrustInventory,
        crate::domain::agents::providers::installed::managed::service::ManagedTrustConfigurationStatus,
        crate::domain::agents::providers::installed::managed::service::ManagedProviderInventoryEntry,
        crate::domain::agents::providers::installed::managed::history::ManagedHistoryEntry,
        crate::domain::agents::providers::installed::managed::history::ManagedHistoryAction,
        crate::domain::agents::providers::installed::managed::quarantine::ManagedQuarantineRecord,
        crate::domain::agents::providers::installed::managed::quarantine::ManagedFailureStage,
        crate::domain::agents::providers::installed::managed::process_policy::ManagedProcessPolicyOutcome,
        crate::domain::agents::providers::installed::managed::process_policy::ManagedProcessControlOutcome,
        crate::domain::agents::providers::installed::managed::SignedManagedProviderIndex,
        crate::domain::agents::providers::installed::managed::SignedProviderCatalog,
        crate::domain::agents::providers::installed::managed::ManagedProviderIndex,
        crate::domain::agents::providers::installed::managed::ManagedProviderPackage,
        crate::domain::agents::providers::installed::managed::ManagedProviderHost,
        crate::domain::agents::providers::installed::managed::ManagedAppCompatibility,
        crate::domain::agents::providers::installed::managed::ManagedPackageAssets,
        crate::domain::agents::providers::installed::managed::ManagedIndexSignature,
        crate::domain::agents::providers::installed::managed::ManagedSignatureAlgorithm,
        crate::domain::agents::providers::installed::descriptor::ProviderDescriptor,
        crate::domain::agents::providers::installed::descriptor::AcpAgentEntry,
        crate::domain::agents::providers::installed::descriptor::AcpDistribution,
        crate::domain::agents::providers::installed::descriptor::AcpBinaryTarget,
        crate::domain::agents::providers::installed::descriptor::AcpPackageDistribution,
        crate::domain::agents::providers::installed::descriptor::HostInstallationSpec,
        crate::domain::agents::providers::installed::descriptor::LocalExecutableSpec,
        editor_routes::PathOrigin,
        editor_routes::ReadFileResponse,
        editor_routes::ResolveEditorPathResponse,
        editor_routes::WriteFileRequest,
        editor_routes::WriteFileResponse,
        crate::domain::editor::format::FormatRequest,
        crate::domain::editor::format::FormatResponse,
        editor_routes::FileTreeEntry,
        editor_routes::TreeCountResponse,
        editor_routes::ContentMatch,
        editor_routes::ContentSearchResponse,
        editor_routes::FileMatchResult,
        editor_routes::FileSearchResponse,
        editor_mutation_routes::CreateFileRequest,
        editor_mutation_routes::CreateFileResponse,
        editor_mutation_routes::CreateFolderRequest,
        editor_mutation_routes::CreateFolderResponse,
        editor_mutation_routes::RenamePathRequest,
        editor_mutation_routes::RenamePathResponse,
        editor_mutation_routes::MovePathRequest,
        editor_mutation_routes::MovePathResponse,
        editor_mutation_routes::TrashPathRequest,
        editor_mutation_routes::TrashPathResponse,
        editor_mutation_routes::EditorRootResponse,
        workspace_models::Setting,
        workspace_models::SetSettingRequest,
        workspace_models::SetSettingsBatchRequest,
        workspace_models::SetModelSettingRequest,
        workspace_models::SetProviderSettingRequest,
        workspace_routes::SettingValueResponse,
        auto_name_routes::AutoNamePromptResponse,
        crate::domain::pull_request_text::PullRequestTextRequest,
        crate::domain::pull_request_text::PullRequestText,
        workspace_routes::SettingsFileResponse,
        workspace_routes::WriteSettingsFileRequest,
        workspace_routes::WriteSettingsFileResponse,
        crate::domain::settings_store::SettingWarning,
        projects_models::Project,
        crate::domain::projects::portable_settings::PortableProjectSettings,
        crate::domain::projects::portable_settings::ExcludedSetting,
        crate::domain::projects::portable_settings::ExclusionReason,
        crate::domain::projects::clone::CloneProjectRequest,
        crate::domain::projects::clone::jobs::CloneJob,
        crate::domain::projects::clone::jobs::CloneJobStatus,
        crate::domain::projects::clone::jobs::CloneOutcome,
        crate::domain::projects::clone::progress::CloneProgress,
        crate::domain::projects::clone::progress::CloneStage,
        crate::domain::projects::clone::error::CloneError,
        crate::domain::projects::clone::error::CloneErrorCode,
        crate::domain::projects::clone::error::CloneErrorDetail,
        projects_models::PublicationReadinessResponse,
        crate::domain::projects::publication_package::PreparePublicationPackageRequest,
        crate::domain::projects::publication_package::PreparedPublicationPackage,
        crate::domain::projects::publication_release::PreviewPublicationReleaseRequest,
        crate::domain::projects::publication_release::PublishPublicationReleaseRequest,
        crate::domain::projects::publication_release::PublicationReleasePreview,
        crate::domain::projects::publication_release::PublicationReleaseArchive,
        crate::domain::projects::publication_operations::PublicationOperationKind,
        crate::domain::projects::publication_operations::PublicationOperationStatus,
        crate::domain::projects::publication_operations::PublicationOperationResult,
        crate::domain::projects::publication_operations::PublicationOperation,
        crate::domain::projects::publication_operations::PublicationOperationsPage,
        crate::domain::projects::publication_release::PublishedProviderRelease,
        crate::domain::projects::publication_release::contribution::PreparePublicationContributionRequest,
        crate::domain::projects::publication_release::contribution::PreparedPublicationContribution,
        crate::domain::projects::publication_release::registry::PreviewPublicationRegistryRequest,
        crate::domain::projects::publication_release::registry::SubmitPublicationRegistryRequest,
        crate::domain::projects::publication_release::registry::PublicationRegistryPreview,
        crate::domain::projects::publication_release::registry::PublicationRegistryResult,
        projects_models::PublicationPreparationStatus,
        projects_models::PublicationReadinessCheck,
        projects_models::PublicationCheckStatus,
        projects_models::CreateProjectRequest,
        projects_models::UpdateProjectRequest,
        projects_models::ProjectFolderChange,
        projects_models::ProjectFolderMode,
        projects_models::UpdateProjectResponse,
        projects_models::ProjectSetting,
        projects_models::SetProjectSettingRequest,
        projects_routes::SuccessResponse,
        projects_icon::ProjectIconCandidate,
        features_models::Feature,
        features_models::FeatureStatus,
        crate::domain::search::models::ConversationIndexEntry,
        crate::domain::search::models::MessageSearchHit,
        features_models::CreateFeatureRequest,
        features_drafts::FeatureDraft,
        features_draft_attachments::DraftAttachment,
        features_draft_attachments::DraftAttachmentContent,
        features_draft_attachments::DraftAttachmentKind,
        features_draft_attachments::SaveDraftAttachmentRequest,
        features_provisional::ChangeFeatureProjectRequest,
        features_provisional::DiscardEmptyFeatureResponse,
        crate::domain::features::launch_branch::LaunchBranch,
        features_models::CreateFeatureResponse,
        features_models::ArchivePreview,
        features_models::ArchiveRequest,
        features_models::ArchiveResponse,
        features_models::ArchiveProjectSessionsResponse,
        crate::domain::features::archive_cleanup::CleanupReport,
        crate::domain::features::archive_cleanup::StepOutcome,
        crate::domain::features::archive_cleanup::StepStatus,
        crate::domain::features::archive_cleanup::routes::ArchiveCleanupStatus,
        crate::domain::features::archive_cleanup::routes::RetryArchiveCleanupRequest,
        features_models::UpdateTitleRequest,
        features_models::UpdateStatusRequest,
        features_models::UpdateLabelRequest,
        features_models::UpdatePinnedRequest,
        features_models::IsEmptyResponse,
        features_models::ArchivedFeatureCount,
        features_models::WorkingDirResponse,
        features_models::FeatureSetting,
        features_models::SetFeatureSettingRequest,
        features_models::SetFeatureModelSettingRequest,
        features_models::SetFeatureProviderSettingRequest,
        features_routes::SuccessResponse,
        ports_models::AllocatedPort,
        ports_models::FeaturePorts,
        ports_models::PortSource,
        resources_models::FeatureResources,
        resources_models::ProcessResources,
        resources_models::ResourceSource,
        crate::domain::mcp::control::gate_routes::FeaturePendingGateResponse,
        crate::domain::mcp::control::gate_routes::FeatureRespondGateRequest,
        crate::domain::mcp::control::gate_routes::FeatureRespondGateResponse,
        crate::domain::mcp::control::gate_routes::FeatureGateDecision,
        crate::domain::mcp::control::gate_routes::FeaturePermissionAction,
        crate::domain::mcp::control::gate_routes::FeaturePlanAction,
        custom_actions_models::CustomAction,
        custom_actions_models::CustomActionVariable,
        custom_actions_models::CustomActionRun,
        custom_actions_models::CreateCustomActionRequest,
        custom_actions_models::UpdateCustomActionRequest,
        custom_actions_models::ReorderCustomActionsRequest,
        custom_actions_models::SetCustomActionVariableRequest,
        custom_actions_models::LastRunSummary,
        custom_actions_models::RunResponse,
        custom_actions_models::ResolvedCommand,
        custom_actions_models::Scope,
        custom_actions_models::TriggeredBy,
        custom_actions_models::SuccessResponse,
        quotas_models::AccountQuota,
        quotas_models::RefreshQuotaRequest,
        quotas_models::QuotaPause,
        quotas_models::ScheduleQuotaResumeRequest,
        quotas_models::QuotaPauseDismissed,
        pr_autopilot_models::PrAutopilot,
        pr_autopilot_models::PrAutopilotState,
        pr_autopilot_models::PrAutopilotReason,
        pr_autopilot_models::EnablePrAutopilotRequest,
        pr_autopilot_models::PrAutopilotStopped,
        goals_models::SessionGoal,
        goals_models::SessionGoalRequest,
        goals_models::SessionGoalActionBody,
        goals_models::SessionGoalActionAck,
        crate::domain::agents::adapter::GoalStatus,
        crate::domain::agents::adapter::GoalAction,
        crate::domain::agents::adapter::QuotaSnapshot,
        crate::domain::agents::adapter::QuotaWindow,
        crate::domain::agents::adapter::QuotaCredits,
        crate::domain::agents::adapter::QuotaUnavailable,
        schedules_models::Schedule,
        schedules_models::ScheduleTarget,
        schedules_models::ScheduleContext,
        schedules_models::ScheduleLastRun,
        schedules_models::ScheduleCondition,
        schedules_models::ScheduleCheckStatus,
        schedules_models::ScheduleLastCheck,
        schedules_models::TargetKind,
        schedules_models::SaveScheduleRequest,
        schedules_models::RecurrenceInput,
        schedules_models::SetScheduleEnabledRequest,
        schedules_models::ScheduleDeleted,
        schedules_models::ScheduleRunResult,
        ws_routes::PromptCommandsResponse,
        ws_control_routes::AgentSessionControlAck,
        virtual_skills_routes::VirtualSkillPayload,
        virtual_skills_routes::VirtualSkillParametersPayload,
        crate::domain::agents::orchestration_skills::SkillMembers,
        crate::domain::agents::orchestration_skills::SkillWorktree,
        ws_protocol::SlashCommandPayload,
        ws_protocol::SlashCommandKindPayload,
        ws_protocol::PromptCommandPolicyPayload,
        ws_protocol::PromptCommandPlacementPayload,
        ws_protocol::SkillReferenceTriggerPayload,
        schedules_recurrence::Recurrence,
        schedules_recurrence::RecurrenceKind,
        feature_layouts_models::FeatureLayout,
        feature_layouts_models::CreateFeatureLayoutRequest,
        feature_layouts_models::UpdateFeatureLayoutRequest,
        feature_layouts_models::SuccessResponse,
        diff_comments_models::DiffComment,
        diff_comments_models::CreateDiffCommentRequest,
        diff_comments_models::UpdateDiffCommentRequest,
        diff_comments_models::DeletedResponse,
        sessions_models::AgentSessionRow,
        sessions_models::AgentBlock,
        sessions_models::AgentImageSize,
        sessions_models::SessionState,
        sessions_models::FeatureAgentStateResponse,
        sessions_activity_digest::AgentDigestToolCall,
        sessions_activity_digest::AgentDigestToolOutcome,
        sessions_activity_digest::AgentActivityDigestEntry,
        sessions_activity_digest::AgentActivityDigestResponse,
        sessions_conversation_images::ConversationImage,
        sessions_prompt_index::SessionPrompt,
        sessions_prompt_index::SessionPromptsResponse,
        sessions_models::MessageFullContentResponse,
        sessions_models::MessagePreviewResponse,
        sessions_models::FeatureRowSummaryResponse,
        session_todo_models::TodoProgress,
        session_todo_models::TodoStatus,
        session_todo_models::TodoEntry,
        session_todo_models::FeatureRowDetailsResponse,
        sessions_models::RefreshSessionResponse,
        terminal_routes::TerminalSessionInfo,
        terminal_routes::KillTerminalsResponse,
        terminal_alacritty_config::AlacrittyConfigResponse,
        terminal_alacritty_config::AlacrittyConfig,
        terminal_alacritty_config::FontConfig,
        terminal_alacritty_config::FontFace,
        terminal_alacritty_config::ColorsConfig,
        terminal_alacritty_config::PrimaryColors,
        terminal_alacritty_config::CursorColors,
        terminal_alacritty_config::AnsiPalette,
        terminal_alacritty_config::CursorConfig,
        terminal_alacritty_config::CursorStyle,
        terminal_alacritty_config::ScrollingConfig,
        claude_code_routes::ProfileView,
        claude_code_routes::ProfilesResponse,
        claude_code_routes::UpsertProfileRequest,
        claude_code_routes::SetActiveProfileRequest,
        claude_code_routes::CustomModelsResponse,
        claude_code_routes::UpsertCustomModelRequest,
        claude_code_routes::SuccessResponse,
        lsp_routes::OpenLspSessionRequest,
        lsp_routes::OpenLspSessionResponse,
        lsp_routes::ListServersResponse,
        usage_stats_health::UsageRecordingIssue,
        usage_stats_models::UsageStatsEntry,
        usage_stats_models::UsageStatsResponse,
        crate::domain::maintenance::routes::ArchivedCleanupRunStatus,
        crate::domain::maintenance::routes::ArchivedCleanupRunResponse,
        crate::domain::lsp::root::LspRootResponse,
        crate::domain::lsp::ServerProbe,
        crate::domain::lsp::LspLanguage,
        crate::domain::lsp::LspCatalogResponse,
        crate::domain::lsp::LspVersionUnavailable,
        crate::domain::lsp::InstallLspRequest,
        crate::domain::lsp::RemoveLspRequest,
        crate::domain::lsp::selection::LspResolveResponse,
        crate::domain::lsp::selection::LspSuggestion,
        crate::domain::lsp::ServerProbeStatus,
        crate::domain::lsp::ServerRole,
        imports_models::ImportConversationSummary,
        imports_models::ImportLocation,
        imports_models::ImportLocationKind,
        imports_models::ImportProviderStatus,
        imports_models::ImportSupport,
        imports_models::ListImportProvidersResponse,
        imports_models::ListImportConversationsResponse,
        imports_models::StartImportRequest,
        imports_models::StartImportResponse,
        imports_models::ImportJobState,
        imports_models::ImportJobStatus,
        imports_models::ImportedRecord,
        imports_models::SkippedRecord,
        imports_models::SkipReason,
        mesh_models::NodeInfo,
        mesh_models::NodeCapabilities,
        mesh_models::ProviderCapability,
        mesh_models::GitCapability,
        mesh_models::UpdateSelfNodeRequest,
        crate::domain::mesh::view::MeshNode,
        crate::domain::mcp::control::mesh_follow::RemoteFollow,
        crate::domain::mesh::load::NodeLoad,
        crate::domain::mesh::placement_query::PlacementQuery,
        crate::domain::mesh::placement_query::PlacementAnswer,
        crate::domain::mesh::launch_queue::model::QueuedLaunch,
        crate::domain::mesh::launch_origin::LaunchOrigin,
        crate::domain::mesh::launch_queue::model::LaunchState,
        crate::domain::mesh::launch_queue::model::LaunchError,
        crate::domain::mesh::launch_queue::model::EnqueueLaunchRequest,
        crate::domain::mesh::session_wire::PeerBranch,
        crate::domain::mesh::placement_query::PlacementEntry,
        crate::domain::mesh::placement_query::PlacedMachine,
        crate::domain::features::placement::ReasonCode,
        crate::domain::mesh::placement::ExclusionCode,
        crate::domain::features::placement::PlacementSummary,
        crate::domain::mesh::pairing::MachinePairingCode,
        crate::domain::mesh::pairing::PairMachineRequest,
        mesh_devices::DeviceBundle,
        mesh_devices::BundleMachine,
        mesh_devices::BundleError,
        remote_models::RemoteStatus,
        remote_models::RemoteBrowserOrigins,
        crate::domain::remote::pairing::PairingState,
        remote_models::RemoteDevice,
        remote_models::RemoteAuditEntry,
        remote_models::PairingCodeResponse,
        remote_models::PairRequest,
        remote_models::PairResponse,
        remote_models::TunnelHostRequest,
        push_models::VapidKeyResponse,
        push_models::PushSubscribeRequest,
        push_models::PushUnsubscribeRequest,
        push_models::PushSubscriptionKeys,
        push_models::PushSubscriptionResponse,
        neovim_protocol::NeovimStartResponse,
        neovim_protocol::OpenFileRequest,
        neovim_migration::NeovimMigrationStatus,
        neovim_migration::NeovimMigrationResponse,
        neovim_migration::NeovimMigrationPluginState,
        ws_protocol::WsEnvelope,
        ws_protocol::SessionInitializedPayload,
        ws_protocol::SessionMessagePayload,
        ws_protocol::SessionUsageUpdatePayload,
        ws_protocol::SessionErrorPayload,
        ws_protocol::SessionWarningPayload,
        ws_protocol::SessionEndedPayload,
        ws_protocol::SessionLifecyclePayload,
        ws_protocol::SessionLifecycleKind,
        ws_protocol::FeatureRenamedPayload,
        ws_protocol::FeatureAutoNamingPayload,
        ws_protocol::FeatureUpdatedPayload,
        ws_protocol::WsSessionAction,
        ws_protocol::WsSessionEvent,
        ws_protocol::SessionAcknowledgedPayload,
        ws_protocol::SessionTranscriptBlockPayload,
        ws_protocol::SessionCompactStartedPayload,
        ws_protocol::SessionCompactStoppedPayload,
        ws_protocol::SessionClearedPayload,
        ws_protocol::SessionMcpServersPayload,
        ws_protocol::SessionPromptSteeringPayload,
        ws_protocol::SessionPromptSuggestionPayload,
        ws_protocol::McpServerStatusPayload,
        ws_protocol::HistoryResultPayload,
        ws_protocol::HistoryAddedPayload,
        ws_protocol::BranchNeedsConfirmPayload,
        ws_protocol::WsSessionCommand,
        ws_protocol::AccessModeSetPayload,
        ws_protocol::BranchPayload,
        ws_protocol::HistoryGetPayload,
        ws_protocol::HistoryAddPayload,
        ws_protocol::RetryWorktreeSetupPayload,
        ws_protocol::RetryWorktreeSetupOkPayload,
        ws_protocol::PermissionDecision,
        ws_protocol::SessionInitPayload,
        ws_protocol::PromptSendPayload,
        ws_protocol::PromptSource,
        ws_protocol::PermissionRespondPayload,
        ws_protocol::GateClosePayload,
        ws_protocol::SessionActionPayload,
        ws_protocol::ProviderSetPayload,
        ws_protocol::ModelSetPayload,
        ws_protocol::ModeSetPayload,
        ws_protocol::EffortSetPayload,
        ws_protocol::SessionConfigSetPayload,
        ws_protocol::FastModeSetPayload,
        ws_protocol::ProfileSetPayload,
        ws_protocol::GateClosedPayload,
        ws_protocol::PromptReceivedPayload,
        ws_protocol::PromptReceiptState,
        ws_protocol::UserMessagePayload,
        ws_protocol::UserMessageDeliveryState,
        ws_protocol::PermissionRequestPayload,
        ws_protocol::ProviderSetOkPayload,
        ws_protocol::ModeChangedPayload,
        ws_protocol::ModelSetOkPayload,
        ws_protocol::EffortSetOkPayload,
        ws_protocol::SessionConfigSnapshotPayload,
        ws_protocol::FastModeSetOkPayload,
        ws_protocol::ProfileChangedPayload,
        ws_protocol::RuntimeOverridesChangedPayload,
        ws_protocol::RuntimeOverridesSetPayload,
        ws_protocol::RuntimeSessionIdPayload,
        ws_protocol::BranchRewoundPayload,
        ws_protocol::BranchForkedPayload,
        ws_protocol::SessionPersistenceStatusPayload,
        ws_protocol::PersistenceStatusState,
        ws_protocol::SessionStreamStatusPayload,
        ws_protocol::StreamStatusState,
        ws_protocol::CommandsGetPayload,
        ws_protocol::CommandsListPayload,
        ws_protocol::CommandsUpdatedPayload,
        super::AgentSelectionResponse,
        crate::domain::agents::ResolvedSelection,
        crate::domain::agents::SelectionOrigin,
    ))
)]
struct ApiDoc;

#[derive(Serialize, utoipa::ToSchema)]
struct HealthResponse {
    status: String,
    /// Fixed identifier; the desktop shell checks this to reject an imposter
    /// that grabbed our port before we could bind.
    service: &'static str,
}

#[utoipa::path(
    get,
    path = "/api/health",
    responses((status = 200, description = "Service is healthy", body = HealthResponse))
)]
async fn health() -> Json<HealthResponse> {
    Json(HealthResponse {
        status: "ok".to_string(),
        service: "cadencr",
    })
}

#[utoipa::path(
    get,
    path = "/api/openapi.json",
    responses((status = 200, description = "OpenAPI specification"))
)]
async fn openapi_spec() -> Json<utoipa::openapi::OpenApi> {
    Json(api_doc())
}

/// Returns the full OpenAPI spec. Used by the runtime endpoint above and by the
/// `dump-openapi` binary that emits the spec for orval client generation.
pub fn api_doc() -> utoipa::openapi::OpenApi {
    let mut document = ApiDoc::openapi();
    document.merge(crate::domain::git::openapi::api_doc());
    document.merge(crate::domain::workflow::worktree_lifecycle::routes::api_doc());
    document
}

pub fn routes() -> Router<AppState> {
    Router::new()
        .route("/api/health", get(health))
        .route("/api/openapi.json", get(openapi_spec))
}

#[cfg(test)]
mod tests {
    use super::api_doc;

    #[test]
    fn session_commands_export_discriminated_payloads_used_by_runtime_routing() {
        use crate::domain::ws_session::protocol::canonical_session_command_action;

        let document = serde_json::to_value(api_doc()).unwrap();
        let schemas = &document["components"]["schemas"];
        let variants = schemas["WsSessionCommand"]["oneOf"].as_array().unwrap();
        assert_eq!(variants.len(), 25);
        for variant in variants {
            let action = variant["properties"]["action"]["enum"][0].as_str().unwrap();
            assert!(
                canonical_session_command_action(action).is_some(),
                "{action}"
            );
            assert!(variant["required"]
                .as_array()
                .unwrap()
                .contains(&serde_json::json!("payload")));
            let payload_ref = variant["properties"]["payload"]["$ref"].as_str().unwrap();
            let payload_name = payload_ref.strip_prefix("#/components/schemas/").unwrap();
            assert!(
                schemas.get(payload_name).is_some(),
                "{action}: {payload_ref}"
            );
        }
        for (action, payload) in [
            ("prompt.send", "PromptSendPayload"),
            ("access_mode.set", "AccessModeSetPayload"),
            ("branch.rewind", "BranchPayload"),
            ("history.add", "HistoryAddPayload"),
            ("retry_worktree_setup", "RetryWorktreeSetupPayload"),
        ] {
            let variant = variants
                .iter()
                .find(|variant| variant["properties"]["action"]["enum"][0] == action)
                .unwrap();
            assert_eq!(
                variant["properties"]["payload"]["$ref"],
                format!("#/components/schemas/{payload}")
            );
        }
        for (schema, optional_fields) in [
            (
                "PromptSendPayload",
                &[
                    "images",
                    "attachments",
                    "message_uuid",
                    "track_prompt_receipt",
                    "source",
                ][..],
            ),
            ("BranchPayload", &["confirm_discard"][..]),
        ] {
            let required = schemas[schema]["required"].as_array().unwrap();
            for field in optional_fields {
                assert!(
                    !required.contains(&serde_json::json!(field)),
                    "{schema}.{field}"
                );
            }
        }
        assert!(schemas["WsEnvelope"]["properties"].get("ref").is_some());
        assert!(!schemas["WsEnvelope"]["required"]
            .as_array()
            .unwrap()
            .contains(&serde_json::json!("ref")));
    }

    #[test]
    fn session_events_export_each_canonical_action_with_its_payload() {
        use crate::domain::ws_session::protocol::WsSessionAction;

        let document = serde_json::to_value(api_doc()).unwrap();
        let schemas = &document["components"]["schemas"];
        let variants = schemas["WsSessionEvent"]["oneOf"].as_array().unwrap();
        let mut actions: std::collections::HashSet<_> = WsSessionAction::all()
            .iter()
            .map(|action| action.as_str())
            .collect();
        assert_eq!(variants.len(), actions.len());
        for variant in variants {
            let action = variant["properties"]["action"]["enum"][0].as_str().unwrap();
            assert!(actions.remove(action), "unknown or repeated event {action}");
            assert!(variant["required"]
                .as_array()
                .unwrap()
                .contains(&serde_json::json!("payload")));
            let payload_ref = variant["properties"]["payload"]["$ref"].as_str().unwrap();
            let payload_name = payload_ref.strip_prefix("#/components/schemas/").unwrap();
            assert!(
                schemas.get(payload_name).is_some(),
                "{action}: {payload_ref}"
            );
            if action == "compact.started" {
                assert_eq!(schemas[payload_name]["type"], "null");
            }
        }
        assert!(actions.is_empty());
    }

    #[test]
    fn descriptor_optional_properties_are_not_advertised_as_nullable() {
        let document = serde_json::to_value(api_doc()).expect("OpenAPI should serialize");
        for (schema, fields) in [
            (
                "AcpAgentEntry",
                &["repository", "website", "license", "icon", "distribution"][..],
            ),
            ("AcpDistribution", &["binary", "npx", "uvx"][..]),
            ("AcpBinaryTarget", &["sha256"][..]),
        ] {
            for field in fields {
                let property = &document["components"]["schemas"][schema]["properties"][field];
                assert!(
                    !contains_null_schema(property),
                    "{schema}.{field} must allow omission but reject explicit null: {property}"
                );
            }
        }
    }

    fn contains_null_schema(value: &serde_json::Value) -> bool {
        match value {
            serde_json::Value::Object(object) => {
                object.get("nullable") == Some(&serde_json::Value::Bool(true))
                    || object
                        .get("type")
                        .is_some_and(|schema_type| match schema_type {
                            serde_json::Value::String(value) => value == "null",
                            serde_json::Value::Array(values) => {
                                values.iter().any(|value| value == "null")
                            }
                            _ => false,
                        })
                    || object.values().any(contains_null_schema)
            }
            serde_json::Value::Array(values) => values.iter().any(contains_null_schema),
            _ => false,
        }
    }
}

/// The table of what a plugin token may call, and the document its SDK's
/// client is generated from, against the routes documented here.
#[cfg(test)]
mod plugin_surface_tests {
    use std::collections::BTreeSet;

    use serde_json::{json, Value};

    use super::api_doc;
    use crate::domain::plugin_tabs::policy::{self, POLICY};
    use crate::domain::plugin_tabs::socket::SOCKET_PATH;
    use crate::domain::plugin_tabs::surface::plugin_surface;

    fn surface() -> Value {
        plugin_surface(&api_doc()).unwrap()
    }

    #[test]
    fn keeps_exactly_the_scoped_policy_operations() {
        let surface = surface();
        let mut documented = BTreeSet::new();
        for (path, item) in surface["paths"].as_object().unwrap() {
            for (verb, operation) in item.as_object().unwrap() {
                documented.insert((path.clone(), verb.to_ascii_uppercase()));
                assert!(operation["x-cadencr-scope"]
                    .as_array()
                    .is_some_and(|s| !s.is_empty()));
                assert_eq!(operation["x-cadencr-tier"], "proposed");
                let id = operation["operationId"].as_str().unwrap();
                assert!(!id.ends_with("_handler"), "{id}");
            }
        }
        let expected: BTreeSet<(String, String)> = policy::surface()
            .map(|entry| (entry.path.to_string(), entry.method.to_string()))
            .collect();
        assert_eq!(documented, expected);
        // Of what a plugin does for itself, only what a page's own code calls.
        let pages = ["projects", "issues", "pulls", "avatar", "conversations"];
        assert!(!surface["paths"]
            .as_object()
            .unwrap()
            .keys()
            .any(|path| path.contains("grants")
                || path.split_once("/self/").is_some_and(|(_, own)| {
                    !pages.contains(&own.split('/').next().unwrap_or(own))
                })));
        let features = &surface["paths"]["/api/features"]["get"]["x-cadencr-scope"];
        assert_eq!(features, &json!(["features:read", "workspace:read"]));
    }

    #[test]
    fn carries_every_referenced_schema_and_the_stream_payloads() {
        let surface = surface();
        let schemas = surface["components"]["schemas"].as_object().unwrap();
        let text = surface.to_string();
        let referenced = text.split("\"$ref\":\"#/components/schemas/").skip(1);
        assert_ne!(referenced.clone().count(), 0);
        for rest in referenced {
            let name = rest.split('"').next().unwrap();
            assert!(schemas.contains_key(name), "missing component {name}");
        }
        assert!(schemas.contains_key("GitStatusSnapshot"));
        assert!(schemas.contains_key("WsSessionAction"));
        assert!(schemas.contains_key("WsSessionEvent"));
        assert!(schemas.contains_key("WsEnvelope"));
        assert!(schemas.contains_key("Feature"));
        assert!(!schemas.contains_key("PluginTabSummary"));
        assert_eq!(
            surface["x-cadencr-stream-topics"].as_array().unwrap().len(),
            6
        );
    }

    #[test]
    fn generated_operation_names_are_unique() {
        let surface = surface();
        let mut ids = BTreeSet::new();
        for item in surface["paths"].as_object().unwrap().values() {
            for operation in item.as_object().unwrap().values() {
                let id = operation["operationId"].as_str().unwrap().to_string();
                assert!(ids.insert(id.clone()), "duplicate operationId {id}");
            }
        }
    }

    /// The table cannot rot: every entry is a documented route with that verb.
    #[test]
    fn every_entry_is_a_registered_route() {
        let document = serde_json::to_value(api_doc()).unwrap();
        for entry in POLICY {
            let operation =
                &document["paths"][entry.path][entry.method.to_ascii_lowercase().as_str()];
            assert!(
                operation.is_object(),
                "{} {} is not in the OpenAPI document",
                entry.method,
                entry.path
            );
        }
    }

    /// A tab id equal to a static `/api/plugin-tabs/<segment>` would have its
    /// `/api/plugin-tabs/{id}/…` routes shadowed by the host's own.
    #[test]
    fn every_static_plugin_tabs_segment_is_a_reserved_id() {
        let document = serde_json::to_value(api_doc()).unwrap();
        let documented = document["paths"].as_object().unwrap().keys().cloned();
        let socket = std::iter::once(SOCKET_PATH.to_string());
        for path in documented.chain(socket) {
            let Some(rest) = path.strip_prefix("/api/plugin-tabs/") else {
                continue;
            };
            let segment = rest.split('/').next().unwrap_or_default();
            if !segment.starts_with('{') {
                assert!(
                    cadencr_plugin_core::tab::RESERVED_IDS.contains(&segment),
                    "`{segment}` ({path}) must be in RESERVED_IDS"
                );
            }
        }
    }
}
