use super::*;

/// Structural validation only. Harness still checks registry, policy and resources.
pub fn validate_read_batch(calls: &[ModelToolCall]) -> p::Result<()> {
    let mut ids = std::collections::BTreeSet::new();
    let mut paths = std::collections::BTreeSet::new();
    if !(2..=4).contains(&calls.len()) {
        return Err(p::Error("invalid file batch size".into()));
    }
    for call in calls {
        let Ok(p::ActionParameters::File {
            operation: p::FileOperation::Read,
            path,
            content: None,
            ..
        }) = serde_json::from_value(call.arguments.clone())
        else {
            return Err(p::Error("batch requires local read operations".into()));
        };
        if call.schema_version.0 != 1
            || call.intent.is_some()
            || call.call_id.0.trim().is_empty()
            || call.tool.0.trim().is_empty()
            || call.tool != calls[0].tool
            || path.trim().is_empty()
            || std::path::Path::new(&path)
                .components()
                .any(|c| c == std::path::Component::ParentDir)
            || !ids.insert(&call.call_id.0)
            || !paths.insert(if cfg!(windows) {
                path.replace('\\', "/").to_lowercase()
            } else {
                path
            })
        {
            return Err(p::Error("duplicate or incomplete file batch".into()));
        }
    }
    Ok(())
}
