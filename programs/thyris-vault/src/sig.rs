//! Instruction argument for the 849-byte Winternitz signature.
//!
//! Wire format: exactly 849 raw bytes (no length prefix), the same bytes Borsh would write for
//! `[u8; 849]`, and the IDL describes it that way. On chain the bytes are copied once into a heap
//! buffer instead of a Borsh array on the 4 KiB SBF stack frame (winternitz.md §7.2 #8).
//!
//! It must be the LAST argument of an instruction: after reading 849 bytes it requires the end of
//! the instruction data, so any trailing byte (wrong length) fails deserialization.

use crate::wots::SIG_LEN;
use anchor_lang::prelude::borsh;
use anchor_lang::prelude::*;
use borsh::io::{Error, ErrorKind, Read, Write};

#[derive(Clone, PartialEq, Eq)]
pub struct WotsSignature(Vec<u8>);

impl WotsSignature {
    pub fn from_bytes(b: &[u8; SIG_LEN]) -> Self {
        Self(b.to_vec())
    }

    pub fn as_array(&self) -> &[u8; SIG_LEN] {
        // length is fixed by the only constructors (from_bytes / deserialize)
        self.0.as_slice().try_into().expect("signature length")
    }
}

impl core::fmt::Debug for WotsSignature {
    fn fmt(&self, f: &mut core::fmt::Formatter<'_>) -> core::fmt::Result {
        write!(f, "WotsSignature({} bytes)", self.0.len())
    }
}

impl AnchorDeserialize for WotsSignature {
    fn deserialize_reader<R: Read>(reader: &mut R) -> borsh::io::Result<Self> {
        let mut v = vec![0u8; SIG_LEN];
        reader.read_exact(&mut v)?;
        let mut extra = [0u8; 1];
        if reader.read(&mut extra)? != 0 {
            return Err(Error::new(ErrorKind::InvalidData, "trailing instruction data after signature"));
        }
        Ok(Self(v))
    }
}

impl AnchorSerialize for WotsSignature {
    fn serialize<W: Write>(&self, writer: &mut W) -> borsh::io::Result<()> {
        writer.write_all(&self.0)
    }
}

#[cfg(feature = "idl-build")]
impl anchor_lang::idl::build::IdlBuild for WotsSignature {
    fn create_type() -> Option<anchor_lang::idl::types::IdlTypeDef> {
        use anchor_lang::idl::types::*;
        Some(IdlTypeDef {
            name: Self::get_full_path(),
            docs: vec!["849-byte Winternitz signature: salt(21) ‖ 36 chain elements(23). Raw bytes, last argument.".into()],
            serialization: IdlSerialization::default(),
            repr: None,
            generics: vec![],
            ty: IdlTypeDefTy::Struct {
                fields: Some(IdlDefinedFields::Tuple(vec![IdlType::Array(Box::new(IdlType::U8), IdlArrayLen::Value(SIG_LEN))])),
            },
        })
    }

    fn get_full_path() -> String {
        format!("{}::{}", module_path!(), "WotsSignature")
    }
}
