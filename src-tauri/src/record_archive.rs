//! Only new historical copies are compressed. Current/previous and existing
//! archives keep their compatible JSON format. Restores consume one complete
//! gzip member, verify its CRC and reject expansion beyond a fixed bound.
use flate2::{bufread::GzDecoder, write::GzEncoder, Compression};
use std::io::{self, Read, Write};

pub const MAX_BYTES: usize = 256 * 1024 * 1024;
const MIN_BYTES: usize = 64 * 1024;

pub fn compress(bytes: &[u8]) -> io::Result<Option<Vec<u8>>> {
    if !(MIN_BYTES..=MAX_BYTES).contains(&bytes.len()) {
        return Ok(None);
    }
    let mut encoder = GzEncoder::new(Vec::new(), Compression::fast());
    encoder.write_all(bytes)?;
    let encoded = encoder.finish()?;
    Ok((encoded.len() * 10 <= bytes.len() * 9).then_some(encoded))
}

pub fn decode(bytes: &[u8]) -> io::Result<String> {
    decode_limited(bytes, MAX_BYTES)
}

fn decode_limited(bytes: &[u8], limit: usize) -> io::Result<String> {
    let invalid = || {
        io::Error::new(
            io::ErrorKind::InvalidData,
            "Invalid or oversized compressed backup",
        )
    };
    if bytes.len() > MAX_BYTES {
        return Err(invalid());
    }
    let mut decoder = GzDecoder::new(bytes);
    let mut decoded = Vec::new();
    decoder
        .by_ref()
        .take(limit as u64 + 1)
        .read_to_end(&mut decoded)?;
    if decoded.len() > limit || !decoder.into_inner().is_empty() {
        return Err(invalid());
    }
    String::from_utf8(decoded).map_err(|_| invalid())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn compression_preserves_unicode_and_rejects_truncation_crc_trailing_and_expansion() {
        let source = "원문 🚀 1.23456789 \"quoted\"\n".repeat(5000);
        let compressed = compress(source.as_bytes()).unwrap().unwrap();
        assert_eq!(decode(&compressed).unwrap(), source);
        assert!(decode(&compressed[..compressed.len() - 1]).is_err());
        let mut damaged = compressed.clone();
        let trailer = damaged.len() - 8;
        damaged[trailer] ^= 1;
        assert!(decode(&damaged).is_err());
        assert!(decode(&[compressed.as_slice(), b"trailing"].concat()).is_err());
        assert!(decode(&[compressed.as_slice(), compressed.as_slice()].concat()).is_err());
        assert!(decode_limited(&compressed, 1000).is_err());
        assert!(compress(b"small compatible JSON").unwrap().is_none());
    }

    #[test]
    #[ignore = "isolated compression stage profile; requires MOLLIPLOG_PROFILE_FIXTURE"]
    fn profile_archive_compression() {
        let path = std::env::var("MOLLIPLOG_PROFILE_FIXTURE").unwrap();
        let bytes = std::fs::read(path).unwrap();
        let started = std::time::Instant::now();
        let compressed = compress(&bytes).unwrap().unwrap();
        let encode_ms = started.elapsed().as_secs_f64() * 1000.0;
        let started = std::time::Instant::now();
        assert_eq!(decode(&compressed).unwrap().as_bytes(), bytes);
        println!(
            "ARCHIVE_PROFILE {}",
            serde_json::json!({"bytes": bytes.len(), "compressedBytes": compressed.len(), "compressMs": encode_ms, "decompressMs": started.elapsed().as_secs_f64() * 1000.0})
        );
    }
}
