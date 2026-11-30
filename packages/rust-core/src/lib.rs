pub mod crypto_ops;
pub mod media_guard;
pub mod spreadsheet_export;
pub mod spreadsheet_import;
pub mod topology;

pub(crate) fn napi_http_error(status: u16, code: &str, message: &str) -> napi::Error {
    let single_line = message
        .replace(['\r', '\n'], " ")
        .trim()
        .to_string();
    napi::Error::from_reason(format!("NAPI_HTTP|{}|{}|{}", status, code, single_line))
}
