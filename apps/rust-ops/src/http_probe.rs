use serde::Deserialize;
use std::time::Duration;

#[derive(Debug, Deserialize)]
struct OllamaTagsResponse {
    #[serde(default)]
    models: Vec<OllamaModelInfo>,
}

#[derive(Debug, Deserialize)]
struct OllamaModelInfo {
    name: String,
}

pub fn normalize_ollama_base_url(raw: Option<&str>) -> Result<String, String> {
    let mut url = raw
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("http://127.0.0.1:11434")
        .to_string();

    while url.ends_with('/') {
        url.pop();
    }
    if let Some(stripped) = url.strip_suffix("/api") {
        url = stripped.to_string();
    } else if let Some(stripped) = url.strip_suffix("/v1") {
        url = stripped.to_string();
    }
    while url.ends_with('/') {
        url.pop();
    }

    if url.to_ascii_lowercase().starts_with("https://") {
        return Err(format!(
            "HTTPS OLLAMA_BASE_URL ({url}) is unsupported by pure-Rust HTTP-only probe; use http://127.0.0.1:11434 or http://localhost:11434"
        ));
    }

    if let Some(rest) = url.strip_prefix("http://host.docker.internal") {
        url = format!("http://127.0.0.1{rest}");
    }

    Ok(url)
}

pub fn probe_ollama_tags(base_url: &str, timeout: Duration) -> Result<Vec<String>, String> {
    if base_url.to_ascii_lowercase().starts_with("https://") {
        return Err(format!(
            "HTTPS URL ({base_url}) is unsupported by pure-Rust HTTP-only probe"
        ));
    }

    let endpoint = format!("{}/api/tags", base_url.trim_end_matches('/'));
    let config = ureq::config::Config::builder()
        .timeout_global(Some(timeout))
        .http_status_as_error(false)
        .build();
    let agent = ureq::Agent::new_with_config(config);

    let mut response = agent
        .get(&endpoint)
        .call()
        .map_err(|err| format!("Failed to reach Ollama at {endpoint}: {err}"))?;

    let status = response.status().as_u16();
    if !(200..300).contains(&status) {
        return Err(format!("Ollama at {endpoint} returned HTTP {status}"));
    }

    let body = response
        .body_mut()
        .read_to_string()
        .map_err(|err| format!("Failed reading Ollama response from {endpoint}: {err}"))?;

    let parsed: OllamaTagsResponse = serde_json::from_str(&body)
        .map_err(|err| format!("Invalid JSON from Ollama /api/tags at {endpoint}: {err}"))?;

    Ok(parsed.models.into_iter().map(|m| m.name).collect())
}

pub fn model_is_present(models: &[String], target_model: &str) -> bool {
    let target = target_model.trim();
    if target.is_empty() {
        return false;
    }
    models.iter().any(|m| {
        let name = m.trim();
        name == target
            || (!target.contains(':') && name.starts_with(&format!("{target}:")))
            || (target.ends_with(":latest")
                && name == target.trim_end_matches(":latest"))
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{Read, Write};
    use std::net::TcpListener;
    use std::thread;

    #[test]
    fn normalizes_ollama_base_urls_and_rejects_https() {
        assert_eq!(
            normalize_ollama_base_url(None).unwrap(),
            "http://127.0.0.1:11434"
        );
        assert_eq!(
            normalize_ollama_base_url(Some("http://host.docker.internal:11434/api/")).unwrap(),
            "http://127.0.0.1:11434"
        );
        assert_eq!(
            normalize_ollama_base_url(Some("http://localhost:11434/v1")).unwrap(),
            "http://localhost:11434"
        );
        assert!(normalize_ollama_base_url(Some("https://ollama.internal:11434")).is_err());
    }

    #[test]
    fn probes_loopback_http_api_tags_and_detects_model() {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = listener.local_addr().unwrap();

        let server = thread::spawn(move || {
            let (mut stream, _) = listener.accept().unwrap();
            let mut buf = [0u8; 1024];
            let _ = stream.read(&mut buf);
            let body = r#"{"models":[{"name":"qwen2.5:7b"},{"name":"nomic-embed-text:latest"}]}"#;
            let resp = format!(
                "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                body.len(),
                body
            );
            stream.write_all(resp.as_bytes()).unwrap();
            stream.flush().unwrap();
        });

        let base = format!("http://{addr}");
        let models = probe_ollama_tags(&base, Duration::from_secs(2)).unwrap();
        server.join().unwrap();

        assert_eq!(models, vec!["qwen2.5:7b", "nomic-embed-text:latest"]);
        assert!(model_is_present(&models, "qwen2.5:7b"));
        assert!(model_is_present(&models, "nomic-embed-text"));
        assert!(!model_is_present(&models, "llama3:8b"));
    }
}
