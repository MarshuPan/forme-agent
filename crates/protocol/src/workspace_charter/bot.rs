//! Bot selectors only narrow an existing workspace grant.
use super::*;

#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub(super) struct BotRules {
    destinations: BTreeMap<String, String>,
    abilities: BTreeMap<String, BTreeSet<String>>,
    legacy: BTreeMap<String, String>,
}

fn key(raw: &str) -> bool {
    raw.len() == 64
        && raw
            .bytes()
            .all(|ch| ch.is_ascii_digit() || (b'a'..=b'f').contains(&ch))
}

impl BotRules {
    pub(super) fn insert(&mut self, rule: &str) -> Result<()> {
        let bad = || Error("invalid or duplicate bot constraint".into());
        let mut fields = rule.splitn(3, ':');
        let tag = fields.next().ok_or_else(bad)?;
        let id = fields.next().filter(|s| key(s)).ok_or_else(bad)?;
        let value = nonempty(fields.next().ok_or_else(bad)?)?;
        if value.chars().any(char::is_control) {
            return Err(bad());
        }
        match tag {
            "bot-run" => {
                if value != "local"
                    && value != "blocked"
                    && !value
                        .strip_prefix("peer:")
                        .is_some_and(|s| !s.is_empty() && s.trim() == s)
                {
                    return Err(bad());
                }
                if self.destinations.insert(id.into(), value).is_some() {
                    return Err(bad());
                }
            }
            "bot-allow" => {
                if !self.abilities.entry(id.into()).or_default().insert(value) {
                    return Err(bad());
                }
            }
            "bot-map" => {
                if !value.strip_prefix("session:sha256:").is_some_and(key)
                    || self.legacy.insert(value, id.into()).is_some()
                {
                    return Err(bad());
                }
            }
            _ => return Err(bad()),
        }
        Ok(())
    }

    pub(super) fn validate(&self) -> Result<()> {
        if self
            .legacy
            .values()
            .chain(self.abilities.keys())
            .any(|id| !self.destinations.contains_key(id))
        {
            return Err(Error("bot restriction has no execution boundary".into()));
        }
        Ok(())
    }
}

impl CharterRules {
    pub fn restricts_bot_session(&self, session: &str) -> bool {
        self.bots.legacy.contains_key(session)
            || session
                .strip_prefix("session:bot-v1:")
                .and_then(|suffix| suffix.split_once(':'))
                .is_some_and(|(id, _)| self.bots.destinations.contains_key(id))
    }

    pub fn permits_bot_action(
        &self,
        session: &str,
        capability: &CapabilityRef,
        peer: Option<&FederatedPeerRef>,
    ) -> bool {
        let id = if let Some(suffix) = session.strip_prefix("session:bot-v1:") {
            let Some((id, nonce)) = suffix.split_once(':') else {
                return false;
            };
            if !key(id) || !key(nonce) {
                return false;
            }
            id
        } else if let Some(id) = self.bots.legacy.get(session) {
            id
        } else {
            return true;
        };
        let Some(dest) = self.bots.destinations.get(id) else {
            return true;
        };
        let matches = match peer {
            None => dest == "local",
            Some(peer) => dest.strip_prefix("peer:") == Some(peer.0.as_str()),
        };
        matches
            && self
                .bots
                .abilities
                .get(id)
                .is_some_and(|caps| caps.contains(&capability.0))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn bot_limits_are_exact_and_never_grant_unlisted_capabilities() {
        let id = "e".repeat(64);
        let session = format!("session:bot-v1:{id}:{}", "1".repeat(64));
        let legacy = format!("session:sha256:{}", "0".repeat(64));
        let cap = CapabilityRef("file:read".into());
        let peer = FederatedPeerRef("peer:office".into());
        for dest in ["blocked", "local", "peer:peer:office"] {
            let mut rules = CharterRules::default();
            rules.bots.insert(&format!("bot-run:{id}:{dest}")).unwrap();
            assert!(!rules.permits_bot_action(&session, &cap, None));
            rules
                .bots
                .insert(&format!("bot-allow:{id}:file:read"))
                .unwrap();
            rules
                .bots
                .insert(&format!("bot-map:{id}:{legacy}"))
                .unwrap();
            rules.bots.validate().unwrap();
            for name in [&session, &legacy] {
                assert_eq!(rules.permits_bot_action(name, &cap, None), dest == "local");
                assert_eq!(
                    rules.permits_bot_action(name, &cap, Some(&peer)),
                    dest == "peer:peer:office"
                );
                assert!(!rules.permits_bot_action(
                    name,
                    &cap,
                    Some(&FederatedPeerRef("other".into()))
                ));
                assert!(!rules.permits_bot_action(name, &CapabilityRef("file:write".into()), None));
            }
            assert!(rules.permits_bot_action("unrelated", &cap, None));
            assert!(!rules.permits_bot_action("session:bot-v1:bad", &cap, None));
            assert!(rules.bots.insert(&format!("bot-run:{id}:local")).is_err());
        }
    }
}
