use super::store::data_dir;
use std::io::{Read, Seek, SeekFrom};
use tauri::http::{Response, StatusCode};
use tauri::AppHandle;

fn byte_range(value: Option<&str>, length: usize) -> Option<(usize, usize)> {
    let value = value?.strip_prefix("bytes=")?;
    let (start, end) = value.split_once('-')?;
    if start.is_empty() {
        let suffix = end.parse::<usize>().ok()?;
        if suffix == 0 {
            return None;
        }
        return Some((length.saturating_sub(suffix), length.checked_sub(1)?));
    }
    let start = start.parse::<usize>().ok()?;
    let end = if end.is_empty() {
        length.checked_sub(1)?
    } else {
        end.parse::<usize>().ok()?.min(length.checked_sub(1)?)
    };
    if start > end || start >= length {
        None
    } else {
        Some((start, end))
    }
}

fn not_found() -> Response<Vec<u8>> {
    Response::builder()
        .status(StatusCode::NOT_FOUND)
        .body(Vec::new())
        .expect("404 response")
}

pub fn handle(
    context: tauri::UriSchemeContext<'_, tauri::Wry>,
    request: tauri::http::Request<Vec<u8>>,
) -> Response<Vec<u8>> {
    let app = context.app_handle();
    let segments: Vec<&str> = request.uri().path().trim_matches('/').split('/').collect();
    let root_media = segments.len() == 2 && matches!(segments[1], "video.mp4" | "cover.jpg");
    let clip_media = segments.len() == 3
        && segments[1] == "clips"
        && segments[2].len() == 6
        && segments[2].as_bytes()[0].is_ascii_digit()
        && segments[2].as_bytes()[1].is_ascii_digit()
        && matches!(&segments[2][2..], ".mp4" | ".jpg");
    if uuid::Uuid::parse_str(segments[0]).is_err() || (!root_media && !clip_media) {
        return not_found();
    }
    let Some(job) = super::store::jobs(app)
        .into_iter()
        .find(|job| job.id == segments[0])
    else {
        return not_found();
    };
    let path = if clip_media {
        job.produced_clips
            .iter()
            .find(|clip| {
                std::path::Path::new(&clip.path)
                    .file_name()
                    .and_then(|name| name.to_str())
                    == Some(segments[2])
            })
            .map(|clip| clip.path.clone())
    } else if segments[1] == "video.mp4" {
        job.output_path
    } else {
        job.cover_path
    };
    let Some(path) = path else {
        return not_found();
    };
    serve(
        app,
        &path,
        request
            .headers()
            .get("range")
            .and_then(|value| value.to_str().ok()),
        segments.last().copied().unwrap_or(""),
        request.method() == tauri::http::Method::HEAD,
    )
}

fn serve(
    app: &AppHandle,
    path: &str,
    range: Option<&str>,
    kind: &str,
    head: bool,
) -> Response<Vec<u8>> {
    let Ok(base) =
        data_dir(app).and_then(|dir| dir.join("jobs").canonicalize().map_err(|e| e.to_string()))
    else {
        return not_found();
    };
    let Ok(path) = std::path::PathBuf::from(path).canonicalize() else {
        return not_found();
    };
    if !path.starts_with(&base) || !path.is_file() {
        return not_found();
    }
    let Ok(mut file) = std::fs::File::open(path) else {
        return not_found();
    };
    let mime = if kind.ends_with(".mp4") {
        "video/mp4"
    } else {
        "image/jpeg"
    };
    let Ok(meta) = file.metadata() else {
        return not_found();
    };
    let size = meta.len() as usize;
    if size == 0 {
        return not_found();
    }
    let (start, end, status, content_range) = if let Some(range) = range {
        let Some((start, end)) = byte_range(Some(range), size) else {
            return Response::builder()
                .status(StatusCode::RANGE_NOT_SATISFIABLE)
                .header("Content-Range", format!("bytes */{size}"))
                .body(Vec::new())
                .unwrap();
        };
        let end = end.min(start.saturating_add(2 * 1024 * 1024 - 1));
        (
            start,
            end,
            StatusCode::PARTIAL_CONTENT,
            Some(format!("bytes {start}-{end}/{size}")),
        )
    } else {
        (0, size - 1, StatusCode::OK, None)
    };
    let count = end - start + 1;
    let mut body = Vec::new();
    if !head
        && (file.seek(SeekFrom::Start(start as u64)).is_err()
            || file.take(count as u64).read_to_end(&mut body).is_err()
            || body.len() != count)
    {
        return not_found();
    }
    let mut builder = Response::builder()
        .status(status)
        .header("Content-Type", mime)
        .header("Accept-Ranges", "bytes")
        .header("Cache-Control", "no-store")
        .header("Content-Length", count.to_string());
    if let Some(content_range) = content_range {
        builder = builder.header("Content-Range", content_range);
    }
    builder.body(body).expect("media response")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn supports_video_seeking_and_rejects_invalid_ranges() {
        assert_eq!(byte_range(Some("bytes=0-1023"), 4096), Some((0, 1023)));
        assert_eq!(byte_range(Some("bytes=1024-"), 4096), Some((1024, 4095)));
        assert_eq!(byte_range(Some("bytes=0-9999"), 4096), Some((0, 4095)));
        assert_eq!(byte_range(Some("bytes=5000-"), 4096), None);
        assert_eq!(byte_range(Some("bytes=20-10"), 4096), None);
        assert_eq!(byte_range(Some("bytes=-128"), 4096), Some((3968, 4095)));
        assert_eq!(byte_range(Some("bytes=-0"), 4096), None);
        assert_eq!(byte_range(Some("items=0-10"), 4096), None);
    }
}
