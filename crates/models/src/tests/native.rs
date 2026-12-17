use super::*;
use std::io::Read;
use std::net::{TcpListener, TcpStream};
use std::time::{Duration, Instant};

fn local(timeout: u64) -> (TcpListener, ChatCompletionsProvider) {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let mut model = profile(ModelStrength::Standard, true);
    model.base_url = Url::parse(format!("http://{}/v1", listener.local_addr().unwrap())).unwrap();
    let provider = ChatCompletionsProvider::new(
        model,
        SecretString::new("local-private").unwrap(),
        p::DurationMs(timeout),
    )
    .unwrap();
    (listener, provider)
}

fn read(socket: &mut TcpStream) {
    socket
        .set_read_timeout(Some(Duration::from_secs(3)))
        .unwrap();
    let mut bytes = Vec::new();
    while !String::from_utf8_lossy(&bytes).contains("\"stream\":false}")
        && !String::from_utf8_lossy(&bytes).contains("\"stream_options\":{\"include_usage\":true}}")
    {
        let mut buf = [0u8; 4096];
        let count = socket.read(&mut buf).unwrap();
        assert_ne!(count, 0);
        bytes.extend_from_slice(&buf[..count]);
        if let Some((headers, body)) = String::from_utf8_lossy(&bytes).split_once("\r\n\r\n") {
            let len = headers
                .lines()
                .find_map(|line| {
                    line.to_lowercase()
                        .strip_prefix("content-length:")?
                        .trim()
                        .parse::<usize>()
                        .ok()
                })
                .unwrap();
            if body.len() >= len {
                break;
            }
        }
    }
}

#[test]
fn same_provider_reuses_connection() {
    let (listener, provider) = local(4000);
    let server = std::thread::spawn(move || {
        let (mut stream, _) = listener.accept().unwrap();
        for _ in 0..2 {
            read(&mut stream);
            let body = r#"{"choices":[{"message":{"content":"ok"},"finish_reason":"stop"}]}"#;
            write!(
                stream,
                "HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: keep-alive\r\n\r\n{body}",
                body.len()
            )
            .unwrap();
        }
    });
    for _ in 0..2 {
        provider.call(ModelRequest::text("one")).unwrap();
    }
    server.join().unwrap();
}

#[test]
fn no_redirect_or_retry_and_bounded_response() {
    for headers in [
        "307 Temporary Redirect\r\nLocation: http://127.0.0.1:1/other\r\nContent-Length: 0",
        "200 OK\r\nContent-Length: 16777217",
        "503 Unavailable\r\nContent-Length: 0",
    ] {
        let (listener, provider) = local(3000);
        let server = std::thread::spawn(move || {
            let (mut stream, _) = listener.accept().unwrap();
            read(&mut stream);
            write!(stream, "HTTP/1.1 {headers}\r\nConnection: close\r\n\r\n").unwrap();
        });
        let error = provider.call(ModelRequest::text("read")).unwrap_err().0;
        server.join().unwrap();
        assert!(!error.contains("local-private"));
        if !headers.starts_with("200") {
            assert!(error.contains(&headers[..3]), "{error}");
        }
        assert_eq!(error.starts_with("retryable"), headers.starts_with("503"));
    }
}

#[test]
fn live_stop_interrupts_a_blocked_body_and_timeouts_remain_unknown() {
    for cancel in [true, false] {
        let (listener, provider) = local(if cancel { 10000 } else { 750 });
        let live = LiveText::default();
        let control = live.clone();
        let (done, rx) = std::sync::mpsc::channel();
        let server = std::thread::spawn(move || {
            let (mut stream, _) = listener.accept().unwrap();
            read(&mut stream);
            write!(
                stream,
                "HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nConnection: close\r\n\r\n"
            )
            .unwrap();
            if cancel {
                control.cancel();
            }
            let _ = rx.recv_timeout(Duration::from_secs(5));
        });
        let start = Instant::now();
        let err = live
            .during(true, || provider.call(ModelRequest::text("stop")))
            .unwrap_err();
        assert!(err.0.starts_with("unknown:"));
        assert_eq!(err.0.contains("cancelled"), cancel);
        assert!(start.elapsed() < Duration::from_secs(4));
        let _ = done.send(());
        server.join().unwrap();
    }
}
