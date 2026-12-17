use super::*;

pub(super) fn proof_headers(
    key: &SigningKey,
    cookie: &str,
    nonce: &str,
) -> Vec<(&'static str, String)> {
    let digest = p::canonical_digest(&(
        p::SchemaVersion(1),
        "forme-web-core-request-v1",
        "GET",
        "/v1/runs",
        b"".as_slice(),
    ))
    .unwrap();
    let session = p::canonical_digest(&(
        p::SchemaVersion(1),
        "web-session-secret",
        cookie.split_once('=').unwrap().1,
    ))
    .unwrap();
    let mut assertion = p::CoreSessionAssertion {
        schema_version: p::SchemaVersion(1),
        install_ref: INSTALL.into(),
        owner: p::OwnerPrincipalRef("owner:lifecycle".into()),
        session_digest: session,
        auth_epoch: 1,
        audience: "forme-core".into(),
        request_digest: digest.clone(),
        expires_at: now_ms() + 30_000,
        nonce: nonce.into(),
        signature: vec![0; 64],
    };
    assertion.signature = key
        .sign(assertion.signing_digest().unwrap().0.as_bytes())
        .to_bytes()
        .to_vec();
    let encoded: String = serde_json::to_vec(&assertion)
        .unwrap()
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect();
    vec![
        ("Authorization", format!("Bearer {BRIDGE_TOKEN}")),
        ("X-Forme-Core-Assertion", encoded),
        ("X-Forme-Request-Digest", digest.0),
    ]
}

pub(super) fn claim(fixture: &Fixture, key: &SigningKey, directory: &std::path::Path) {
    std::fs::create_dir(directory).unwrap();
    let identity = WebIdentityStore::open(directory, INSTALL, key.verifying_key()).unwrap();
    let commitment = identity
        .prepare_claim(
            "claim:workbench",
            "fixture",
            SensitivePassword::new(PASSWORD.into()),
        )
        .unwrap();
    let receipt = p::WebClaimCommit {
        schema_version: p::SchemaVersion(1),
        install_ref: INSTALL.into(),
        operation_id: "claim:workbench".into(),
        candidate_ref: "data:workbench".into(),
        owner: fixture.config.owner.clone(),
        account_commitment: commitment,
        expires_at: now_ms() + 60_000,
    };
    let digest = p::canonical_digest(&("forme-web-claim-commit-v1", &receipt)).unwrap();
    identity
        .commit_claim(&p::SignedWebClaimCommit {
            schema_version: p::SchemaVersion(1),
            receipt,
            signature: key.sign(digest.0.as_bytes()).to_bytes().to_vec(),
        })
        .unwrap();
}
