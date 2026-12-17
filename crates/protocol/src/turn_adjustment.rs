use crate::*;
use serde::{Deserialize, Serialize};

#[derive(Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct TurnAdjustment {
    pub schema_version: SchemaVersion,
    pub command: String,
    pub run: RunId,
    pub session: SessionId,
    pub after: u64,
    pub text: String,
}
impl TurnAdjustment {
    pub fn validate(&self) -> Result<()> {
        validate_product_id(&self.command)?;
        validate_product_id(&self.run.0)?;
        validate_product_id(&self.session.0)?;
        if self.schema_version.0 != 1
            || self.after == 0
            || self.text.trim().is_empty()
            || self.text.len() > 24000
            || self.text.chars().count() > 6000
            || self.text.contains('\0')
        {
            return Err(Error("invalid turn adjustment".into()));
        }
        Ok(())
    }
}
