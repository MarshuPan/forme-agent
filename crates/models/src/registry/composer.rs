//! Per-turn options only affect a clone of the selected HTTP transport.
use super::*;

impl ModelRegistry {
    pub fn composer_models(&self, request: &ModelSelectionRequest) -> Vec<p::ComposerModel> {
        let preferred = self.select_foreground(request).ok().map(|s| s.selected);
        self.models
            .values()
            .filter(|entry| self.select_turn(request, Some(entry.reference())).is_ok())
            .map(|entry| {
                let profile = entry.profile();
                let (efforts, fast) = if entry.http.is_some() {
                    features(&profile.model)
                } else {
                    (Vec::new(), false)
                };
                p::ComposerModel {
                    schema_version: p::SchemaVersion(1),
                    profile: entry.reference().clone(),
                    actual: profile.profile_ref(),
                    name: profile.model.clone(),
                    context_window: profile.capability.context_window,
                    vision_binding: entry
                        .http
                        .as_ref()
                        .and_then(|_| crate::vision::binding(profile)),
                    efforts,
                    fast,
                    preferred: preferred.as_ref() == Some(entry.reference()),
                }
            })
            .collect()
    }

    pub fn turn_provider(
        &self,
        id: &p::ModelProfileRef,
        options: &p::ComposerOptions,
    ) -> p::Result<Arc<dyn ModelProvider>> {
        self.turn_with_images(id, options, vec![])
    }

    pub fn turn_with_images(
        &self,
        id: &p::ModelProfileRef,
        options: &p::ComposerOptions,
        images: Vec<crate::TurnImage>,
    ) -> p::Result<Arc<dyn ModelProvider>> {
        if options.images.len() != images.len()
            || !images
                .iter()
                .zip(&options.images)
                .all(|(image, id)| image.reference() == id)
            || images.iter().map(|image| image.len()).sum::<usize>() > 4 * 1024 * 1024
            || images.len() > 2
            || (images.is_empty() != options.vision_binding.is_none())
        {
            return Err(p::Error(
                "turn images do not match the signed selection".into(),
            ));
        }
        if options
            .model
            .as_ref()
            .is_some_and(|selected| selected != id)
        {
            return Err(p::Error("turn profile changed".into()));
        }
        if options.effort.is_none() && !options.fast && images.is_empty() {
            return self.provider(id);
        }
        let entry = self
            .get(id)
            .ok_or_else(|| p::Error("turn model is missing".into()))?;
        if !images.is_empty() && crate::vision::binding(&entry.profile) != options.vision_binding {
            return Err(p::Error("image destination changed".into()));
        }
        let (efforts, fast) = features(&entry.profile.model);
        if options.model.is_none()
            || options.effort.is_some_and(|v| !efforts.contains(&v))
            || (options.fast && !fast)
        {
            return Err(p::Error("turn settings are unsupported".into()));
        }
        let transport = entry
            .http
            .as_deref()
            .ok_or_else(|| p::Error("turn settings require HTTP".into()))?;
        let mut provider = transport.clone();
        provider.effort = options.effort;
        provider.fast = options.fast;
        provider.images = images;
        Ok(Arc::new(provider))
    }
}

// Chat Completions capability allowlist. Do not infer support from model strength.
// Priority is a request to the provider, never a claim of a service guarantee.
fn features(name: &str) -> (Vec<p::ThinkingEffort>, bool) {
    use p::ThinkingEffort::*;
    match name {
        "gpt-5.2" | "gpt-5.4" | "gpt-5.4-mini" => (vec![Low, Medium, High, Xhigh], true),
        "gpt-5" | "gpt-5-mini" | "gpt-5.1" | "o3" | "o4-mini" => (vec![Low, Medium, High], true),
        "o3-mini" | "gpt-5-nano" => (vec![Low, Medium, High], false),
        "gpt-4.1" | "gpt-4.1-mini" | "gpt-4o" => (vec![], true),
        _ => (vec![], false),
    }
}
