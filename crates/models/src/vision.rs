//! Ephemeral, redacted media for a single explicitly selected model transport.
use super::*;
use base64::{engine::general_purpose::STANDARD, Engine};
use serde_json::{json, Value};

pub(crate) fn binding(profile: &ModelProfile) -> Option<p::SchemaDigest> {
    if !matches!(
        profile.model.as_str(),
        "gpt-4o"
            | "gpt-4o-mini"
            | "gpt-4.1"
            | "gpt-4.1-mini"
            | "gpt-5"
            | "gpt-5-mini"
            | "gpt-5.1"
            | "gpt-5.2"
            | "gpt-5.4"
            | "gpt-5.4-mini"
            | "o3"
            | "o4-mini"
    ) {
        return None;
    }
    p::canonical_digest(&(
        "turn-image-v2",
        &profile.provider,
        &profile.model,
        profile.base_url.as_str(),
    ))
    .ok()
}

#[derive(Clone)]
pub struct TurnImage {
    id: p::ContentRef,
    media: &'static str,
    bytes: Arc<[u8]>,
}
impl std::fmt::Debug for TurnImage {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("TurnImage(redacted)")
    }
}
impl TurnImage {
    pub fn verified(id: p::ContentRef, media: &str, bytes: Vec<u8>) -> p::Result<Self> {
        if bytes.len() > 4 * 1024 * 1024 {
            return Err(p::Error("image exceeds turn size limit".into()));
        }
        let media = match media {
            "image/png"
                if bytes.starts_with(b"\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR")
                    && bytes.ends_with(b"\x00\x00\x00\x00IEND\xaeB\x60\x82") =>
            {
                "image/png"
            }
            "image/jpeg" if bytes.starts_with(&[255, 216, 255]) && bytes.ends_with(&[255, 217]) => {
                "image/jpeg"
            }
            _ => return Err(p::Error("expected a PNG or JPEG artifact".into())),
        };
        Ok(Self {
            id,
            media,
            bytes: bytes.into(),
        })
    }
    pub(crate) fn reference(&self) -> &p::ContentRef {
        &self.id
    }
    pub(crate) fn len(&self) -> usize {
        self.bytes.len()
    }
    pub(crate) fn part(&self) -> Value {
        json!({"type":"image_url","image_url":{"url":format!("data:{};base64,{}",self.media,STANDARD.encode(&self.bytes))}})
    }
}
