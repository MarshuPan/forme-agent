use super::*;

#[tokio::test]
async fn turn_vision_rejects_cross_scope_and_does_not_follow_the_next_turn() {
    let mut fixture = Fixture::new();
    fixture.config.models[0].model = "gpt-5.4".into();
    let runtime = fixture.build();
    let owner = p::VerifiedPrincipal(fixture.config.owner.0.clone());
    let workspace = &fixture.config.workspace;
    let model = runtime
        .harness()
        .composer_models()
        .into_iter()
        .next()
        .unwrap();
    let session = p::SessionId("session:vision".into());
    let upload = |key: &str, bytes: &str| {
        runtime
            .upload_workbench_artifact(
                &owner,
                p::ArtifactUploadCommand {
                    schema_version: p::SchemaVersion(1),
                    command: p::IdempotencyKey(key.into()),
                    workspace: Some(workspace.clone()),
                    session: session.clone(),
                    file_name: "image.png".into(),
                    media_type: "image/png".into(),
                    bytes_hex: bytes.into(),
                },
            )
            .unwrap()
            .content_ref
    };
    // Minimal signature envelope for a transport test. The browser test uses a decoded raster.
    let good = upload(
        "file:png",
        "89504e470d0a1a0a0000000d494844520000000049454e44ae426082",
    );
    let bad = upload("file:mismatch", "41424344");
    let settings = p::ComposerOptions {
        schema_version: p::SchemaVersion(2),
        permission: p::TurnPermission::Ask,
        model: Some(model.profile),
        effort: None,
        fast: false,
        images: vec![good.clone()],
        vision_binding: model.vision_binding,
    };
    let submit = |key: &str, sid: &str, options: Option<p::ComposerOptions>| {
        runtime.submit_composed_turn(
            &owner,
            workspace,
            p::RunRequest {
                schema_version: p::SchemaVersion(1),
                source: p::Source::UserTurn,
                session: p::SessionRef(sid.into()),
                agent_profile: fixture.config.agent_profile.clone(),
                input: p::RunInput("Check the receipt".into()),
                budget: None,
                idempotency_key: Some(p::IdempotencyKey(key.into())),
            },
            options,
        )
    };
    assert!(submit("cmd:other", "session:other", Some(settings.clone())).is_err());
    for invalid in [
        p::ComposerOptions {
            images: vec![bad],
            ..settings.clone()
        },
        p::ComposerOptions {
            images: vec![good.clone(), good],
            ..settings.clone()
        },
        p::ComposerOptions {
            vision_binding: Some(p::sha256_content_digest(b"changed")),
            ..settings.clone()
        },
        p::ComposerOptions {
            schema_version: p::SchemaVersion(1),
            ..settings.clone()
        },
        p::ComposerOptions {
            model: None,
            ..settings.clone()
        },
    ] {
        assert!(submit("cmd:invalid", &session.0, Some(invalid)).is_err());
    }
    assert_eq!(fixture.calls.load(Ordering::SeqCst), 0);
    for (key, options) in [("cmd:picture", Some(settings)), ("cmd:plain", None)] {
        fixture.release.send(()).unwrap();
        let run = submit(key, &session.0, options).unwrap();
        let recorded = super::super::turn_actions::await_result(&runtime, &run).await;
        assert_eq!(
            recorded
                .iter()
                .filter(|e| e.kind == p::EventKind::ModelCallFinished)
                .count(),
            1
        );
        assert_eq!(
            recorded
                .iter()
                .filter(|e| e.kind == p::EventKind::RunComplete)
                .count(),
            1
        );
        assert!(!serde_json::to_string(&recorded)
            .unwrap()
            .contains("data:image"));
    }
    let requests = fixture.requests.lock().unwrap();
    assert_eq!(requests.len(), 2);
    assert!(requests[0].to_string().contains("data:image/png;base64,"));
    assert!(!requests[1].to_string().contains("image_url"));
}
