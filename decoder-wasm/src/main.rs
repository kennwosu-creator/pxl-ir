use std::fs;

struct ByteReader<'a> {
    data: &'a [u8],
    pos: usize,
}

impl<'a> ByteReader<'a> {
    fn new(data: &'a [u8]) -> Self {
        Self { data, pos: 0 }
    }

    fn remaining(&self) -> usize {
        self.data.len().saturating_sub(self.pos)
    }

    fn u8(&mut self) -> Result<u8, &'static str> {
        if self.pos >= self.data.len() {
            return Err("Unexpected EOF");
        }
        let b = self.data[self.pos];
        self.pos += 1;
        Ok(b)
    }

    fn u16_le(&mut self) -> Result<u16, &'static str> {
        let b0 = self.u8()? as u16;
        let b1 = self.u8()? as u16;
        Ok(b0 | (b1 << 8))
    }

    fn i16_le(&mut self) -> Result<i16, &'static str> {
        Ok(self.u16_le()? as i16)
    }

    fn u32_le(&mut self) -> Result<u32, &'static str> {
        let b0 = self.u8()? as u32;
        let b1 = self.u8()? as u32;
        let b2 = self.u8()? as u32;
        let b3 = self.u8()? as u32;
        Ok(b0 | (b1 << 8) | (b2 << 16) | (b3 << 24))
    }

    fn varint(&mut self) -> Result<u32, &'static str> {
        let mut result: u32 = 0;
        let mut shift = 0;
        loop {
            let b = self.u8()?;
            result |= ((b & 0x7f) as u32) << shift;
            if (b & 0x80) == 0 {
                return Ok(result);
            }
            shift += 7;
            if shift > 28 {
                return Err("Varint overflow");
            }
        }
    }

    fn zigzag_varint(&mut self) -> Result<i32, &'static str> {
        let n = self.varint()?;
        Ok(((n >> 1) as i32) ^ (-((n & 1) as i32)))
    }

    fn slice(&mut self, len: usize) -> Result<&'a [u8], &'static str> {
        if self.pos + len > self.data.len() {
            return Err("Chunk payload out of bounds");
        }
        let s = &self.data[self.pos..self.pos + len];
        self.pos += len;
        Ok(s)
    }
}

fn decode_pxlb(bytes: &[u8]) -> Result<(), &'static str> {
    let mut r = ByteReader::new(bytes);

    let magic = r.slice(4)?;
    if magic != b"PXLB" {
        return Err("Invalid magic header");
    }
    let version = r.u8()?;
    let flags = r.u8()?;
    let width = r.u16_le()?;
    let height = r.u16_le()?;
    let _reserved = r.u16_le()?;

    println!(
        "[HEADER] PXLB v{} | {}x{} | colorspace={} | streaming={}",
        version,
        width,
        height,
        if flags & 1 != 0 { "OKLCH" } else { "sRGB" },
        flags & 2 != 0
    );

    while r.remaining() > 0 {
        let chunk_id = r.varint()?;
        let opcode = r.u8()?;
        let payload_len = r.varint()? as usize;
        let payload_bytes = r.slice(payload_len)?;
        let mut p = ByteReader::new(payload_bytes);

        match opcode {
            0x01 => {
                let layer_id = p.u8()?;
                let blend = p.u8()?;
                let opacity = p.u8()?;
                println!("  [Chunk {:02}] OP_LAYER_BEGIN  -> id={}, blend={}, opacity={}", chunk_id, layer_id, blend, opacity);
            }
            0x10 => {
                let angle = p.i16_le()?;
                let stop_count = p.u8()?;
                print!("  [Chunk {:02}] OP_GRAD_LINEAR  -> angle={}deg, stops=[", chunk_id, angle);
                for i in 0..stop_count {
                    let off = p.u8()? as f32 / 255.0;
                    let (cr, cg, cb, ca) = (p.u8()?, p.u8()?, p.u8()?, p.u8()?);
                    if i > 0 { print!(", "); }
                    print!("{:.2}:rgba({},{},{},{})", off, cr, cg, cb, ca);
                }
                println!("]");
            }
            0x20 => {
                let mat_type = p.u8()?;
                let seed = p.u32_le()?;
                let scale = p.u16_le()? as f32 / 256.0;
                let (cr, cg, cb, ca) = (p.u8()?, p.u8()?, p.u8()?, p.u8()?);
                println!(
                    "  [Chunk {:02}] OP_MAT_PROC     -> type={}, seed={}, scale={:.2}, tint=rgba({},{},{},{})",
                    chunk_id, mat_type, seed, scale, cr, cg, cb, ca
                );
            }
            0x30 => {
                let vcount = p.varint()?;
                let mut x = 0;
                let mut y = 0;
                let mut pts = Vec::with_capacity(vcount as usize);
                for _ in 0..vcount {
                    x += p.zigzag_varint()?;
                    y += p.zigzag_varint()?;
                    pts.push((x, y));
                }
                println!("  [Chunk {:02}] OP_MASK_POLY    -> vertices={:?}", chunk_id, pts);
            }
            0xFF => {
                println!("  [Chunk {:02}] OP_LAYER_END    -> commit layer to GPU", chunk_id);
            }
            _ => return Err("Unknown opcode"),
        }
    }

    Ok(())
}

fn main() {
    let data = fs::read("scene.pxlb").expect("Failed to read scene.pxlb");
    println!("Loaded {} bytes from scene.pxlb", data.len());
    if let Err(e) = decode_pxlb(&data) {
        eprintln!("Decode error: {}", e);
        std::process::exit(1);
    }
}
