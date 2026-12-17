//! Optional settings on a signed workbench turn. Never an authority grant.
use crate::{ModelProfileRef, SchemaVersion, WorkbenchRunSubmission};
use serde::{Deserialize, Serialize};

#[derive(Debug, Copy, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum TurnPermission {
    Ask,
    Delegate,
    Full,
}

#[derive(Debug, Copy, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ThinkingEffort {
    Low,
    Medium,
    High,
    Xhigh,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ComposerOptions {
    pub schema_version: SchemaVersion,
    pub permission: TurnPermission,
    pub model: Option<ModelProfileRef>,
    pub effort: Option<ThinkingEffort>,
    pub fast: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub vision_binding: Option<crate::SchemaDigest>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub images: Vec<crate::ContentRef>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ComposerModel {
    pub schema_version: SchemaVersion,
    pub profile: ModelProfileRef,
    pub actual: ModelProfileRef,
    pub name: String,
    pub context_window: u32,
    pub efforts: Vec<ThinkingEffort>,
    pub fast: bool,
    pub preferred: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub vision_binding: Option<crate::SchemaDigest>,
}

impl ComposerOptions {
    pub fn validate(&self, models: &[ComposerModel]) -> crate::Result<()> {
        let version_ok = match self.schema_version.0 {
            1 => self.vision_binding.is_none() && self.images.is_empty(),
            2 => {
                self.model.is_some()
                    && self.vision_binding.is_some()
                    && (1..=2).contains(&self.images.len())
                    && self.images.first() != self.images.get(1)
                    && self.images.iter().all(|id| {
                        id.0.strip_prefix("content:").is_some_and(|digest| {
                            crate::sha256_digest_bytes(&crate::SchemaDigest(digest.into())).is_ok()
                        })
                    })
            }
            _ => false,
        };
        let supported = match &self.model {
            None => self.effort.is_none() && !self.fast,
            Some(id) => models.iter().any(|m| {
                m.profile == *id
                    && (self.vision_binding.is_none() || m.vision_binding == self.vision_binding)
                    && (!self.fast || m.fast)
                    && self.effort.is_none_or(|value| m.efforts.contains(&value))
            }),
        };
        if !version_ok || !supported {
            return Err(crate::Error("unsupported turn settings".into()));
        }
        Ok(())
    }
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields, untagged)]
pub enum SignedWorkbenchTurn {
    Configured {
        submission: WorkbenchRunSubmission,
        composer: ComposerOptions,
    },
    Legacy(WorkbenchRunSubmission),
}
