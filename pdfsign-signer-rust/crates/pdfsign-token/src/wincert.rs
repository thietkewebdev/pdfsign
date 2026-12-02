//! Signing through the Windows certificate store (CryptoAPI / CNG).
//!
//! Some Vietnamese CA drivers (seen with Vina-CA "SmartSign" tokens, driver `Vina-CAv3.dll`)
//! expose the certificate and public key over PKCS#11 but never the private key. Their token
//! manager registers the certificate in the user's "My" store, linked to the vendor CSP/KSP,
//! which is how tax software signs. When PKCS#11 shows no private key we look the same
//! certificate up there and sign the SHA-256 digest through Windows instead.
//!
//! The PIN already passed a PKCS#11 login, so it is handed to the provider to avoid a second
//! prompt; providers that refuse it show their own PIN dialog.

use std::sync::atomic::{AtomicIsize, Ordering};

static PARENT_WINDOW: AtomicIsize = AtomicIsize::new(0);

/// Window that owns the token software's own dialogs (PIN prompt): they then open on top of
/// it instead of behind an always-on-top window. 0 = no owner.
pub fn set_parent_window(hwnd: isize) {
    PARENT_WINDOW.store(hwnd, Ordering::SeqCst);
}

#[cfg_attr(not(windows), allow(dead_code))]
fn parent_window() -> isize {
    PARENT_WINDOW.load(Ordering::SeqCst)
}

/// A certificate in the Windows store whose private key Windows can use.
pub struct StoreKey(imp::Key);

impl StoreKey {
    /// The store entry for `cert_der` (current user first, then local machine), if any.
    pub fn find(cert_der: &[u8], pin: Option<&str>) -> Option<StoreKey> {
        imp::Key::find(cert_der, pin).map(StoreKey)
    }

    /// RSA PKCS#1 v1.5 signature over a SHA-256 digest, big-endian like PKCS#11 returns it.
    pub fn sign_sha256_digest(&self, digest: &[u8; 32]) -> Result<Vec<u8>, String> {
        self.0.sign(digest)
    }
}

#[cfg(windows)]
mod imp {
    use windows_sys::Win32::Security::Cryptography::{
        CertCloseStore, CertDuplicateCertificateContext, CertEnumCertificatesInStore,
        CertFreeCertificateContext, CertOpenStore, CryptAcquireCertificatePrivateKey,
        CryptCreateHash, CryptDestroyHash, CryptReleaseContext, CryptSetHashParam,
        CryptSetProvParam, CryptSignHashW, NCryptFreeObject, NCryptSetProperty, NCryptSignHash,
        AT_SIGNATURE, BCRYPT_PAD_PKCS1, BCRYPT_PKCS1_PADDING_INFO, BCRYPT_SHA256_ALGORITHM,
        CALG_SHA_256, CERT_CONTEXT, CERT_NCRYPT_KEY_SPEC, CERT_STORE_OPEN_EXISTING_FLAG,
        CERT_STORE_PROV_SYSTEM_W, CERT_STORE_READONLY_FLAG, CERT_SYSTEM_STORE_CURRENT_USER,
        CERT_SYSTEM_STORE_LOCAL_MACHINE, CRYPT_ACQUIRE_ALLOW_NCRYPT_KEY_FLAG, HP_HASHVAL,
        NCRYPT_PIN_PROPERTY, NCRYPT_WINDOW_HANDLE_PROPERTY, PP_CLIENT_HWND, PP_KEYEXCHANGE_PIN,
        PP_SIGNATURE_PIN,
    };

    pub struct Key {
        ctx: *const CERT_CONTEXT,
        pin: Option<String>,
    }

    // SAFETY: the certificate context is a refcounted, immutable Win32 object; it is only read
    // (and freed once, in Drop) by whichever thread owns the Key.
    unsafe impl Send for Key {}

    impl Drop for Key {
        fn drop(&mut self) {
            // SAFETY: `ctx` came from CertDuplicateCertificateContext and is freed exactly once.
            unsafe {
                CertFreeCertificateContext(self.ctx);
            }
        }
    }

    fn wide(s: &str) -> Vec<u16> {
        s.encode_utf16().chain(std::iter::once(0)).collect()
    }

    fn last_error() -> String {
        let e = std::io::Error::last_os_error();
        format!("{e} (0x{:08x})", e.raw_os_error().unwrap_or(0) as u32)
    }

    /// SAFETY: `hash` must be a live HCRYPTHASH of a provider holding the key for `spec`.
    unsafe fn capi_sign_hash(hash: usize, spec: u32, digest: &[u8; 32]) -> Result<Vec<u8>, String> {
        // SAFETY: per the function contract; buffers are live locals of the stated sizes.
        unsafe {
            if CryptSetHashParam(hash, HP_HASHVAL, digest.as_ptr(), 0) == 0 {
                return Err(format!("Windows (CSP) không nhận mã băm: {}", last_error()));
            }
            let mut len: u32 = 0;
            if CryptSignHashW(
                hash,
                spec,
                std::ptr::null(),
                0,
                std::ptr::null_mut(),
                &mut len,
            ) == 0
            {
                return Err(format!("Windows (CSP) không ký được: {}", last_error()));
            }
            let mut sig = vec![0u8; len as usize];
            if CryptSignHashW(hash, spec, std::ptr::null(), 0, sig.as_mut_ptr(), &mut len) == 0 {
                return Err(format!("Windows (CSP) không ký được: {}", last_error()));
            }
            sig.truncate(len as usize);
            // CryptoAPI returns the signature little-endian.
            sig.reverse();
            Ok(sig)
        }
    }

    impl Key {
        pub fn find(cert_der: &[u8], pin: Option<&str>) -> Option<Key> {
            for location in [
                CERT_SYSTEM_STORE_CURRENT_USER,
                CERT_SYSTEM_STORE_LOCAL_MACHINE,
            ] {
                let name = wide("My");
                let flags = location | CERT_STORE_READONLY_FLAG | CERT_STORE_OPEN_EXISTING_FLAG;
                // SAFETY: plain Win32 calls; `name` outlives CertOpenStore, each enumerated
                // context is read before the next call frees it, the match is duplicated before
                // the store is closed, and the store is closed exactly once.
                unsafe {
                    let store = CertOpenStore(
                        CERT_STORE_PROV_SYSTEM_W,
                        0,
                        0,
                        flags,
                        name.as_ptr() as *const core::ffi::c_void,
                    );
                    if store.is_null() {
                        continue;
                    }
                    let mut found: *const CERT_CONTEXT = std::ptr::null();
                    let mut ctx = CertEnumCertificatesInStore(store, std::ptr::null());
                    while !ctx.is_null() {
                        let c = &*ctx;
                        if !c.pbCertEncoded.is_null()
                            && std::slice::from_raw_parts(c.pbCertEncoded, c.cbCertEncoded as usize)
                                == cert_der
                        {
                            found = CertDuplicateCertificateContext(ctx);
                            CertFreeCertificateContext(ctx);
                            break;
                        }
                        ctx = CertEnumCertificatesInStore(store, ctx);
                    }
                    CertCloseStore(store, 0);
                    if !found.is_null() {
                        return Some(Key {
                            ctx: found,
                            pin: pin.map(str::to_string),
                        });
                    }
                }
            }
            None
        }

        pub fn sign(&self, digest: &[u8; 32]) -> Result<Vec<u8>, String> {
            let hwnd = super::parent_window();
            if hwnd != 0 {
                // CryptoAPI: owner window for every CSP dialog of this process.
                // SAFETY: PP_CLIENT_HWND with a NULL provider takes a pointer to an HWND.
                unsafe {
                    CryptSetProvParam(0, PP_CLIENT_HWND, &hwnd as *const isize as *const u8, 0);
                }
            }
            let mut handle: usize = 0;
            let mut spec: u32 = 0;
            let mut must_free: windows_sys::core::BOOL = 0;
            // SAFETY: `ctx` is a live certificate context; out-pointers are valid locals.
            let ok = unsafe {
                CryptAcquireCertificatePrivateKey(
                    self.ctx,
                    CRYPT_ACQUIRE_ALLOW_NCRYPT_KEY_FLAG,
                    std::ptr::null(),
                    &mut handle,
                    &mut spec,
                    &mut must_free,
                )
            };
            if ok == 0 {
                return Err(format!(
                    "Windows không mở được khóa của chứng thư: {}",
                    last_error()
                ));
            }
            let result = if spec == CERT_NCRYPT_KEY_SPEC {
                self.sign_cng(handle, digest)
            } else {
                self.sign_capi(handle, spec, digest)
            };
            if must_free != 0 {
                // SAFETY: we own `handle` (must_free) and release it once, with the API matching
                // its kind.
                unsafe {
                    if spec == CERT_NCRYPT_KEY_SPEC {
                        NCryptFreeObject(handle);
                    } else {
                        CryptReleaseContext(handle, 0);
                    }
                }
            }
            result
        }

        fn sign_cng(&self, key: usize, digest: &[u8; 32]) -> Result<Vec<u8>, String> {
            // SAFETY: `key` is a live NCRYPT_KEY_HANDLE; every buffer pointer and length below
            // describes a live local of that size.
            unsafe {
                let hwnd = super::parent_window();
                if hwnd != 0 {
                    NCryptSetProperty(
                        key,
                        NCRYPT_WINDOW_HANDLE_PROPERTY,
                        &hwnd as *const isize as *const u8,
                        std::mem::size_of::<isize>() as u32,
                        0,
                    );
                }
                if let Some(pin) = &self.pin {
                    let w = wide(pin);
                    NCryptSetProperty(
                        key,
                        NCRYPT_PIN_PROPERTY,
                        w.as_ptr() as *const u8,
                        (w.len() * 2) as u32,
                        0,
                    );
                }
                let padding = BCRYPT_PKCS1_PADDING_INFO {
                    pszAlgId: BCRYPT_SHA256_ALGORITHM,
                };
                let pad = &padding as *const BCRYPT_PKCS1_PADDING_INFO as *const core::ffi::c_void;
                let mut len: u32 = 0;
                let hr = NCryptSignHash(
                    key,
                    pad,
                    digest.as_ptr(),
                    32,
                    std::ptr::null_mut(),
                    0,
                    &mut len,
                    BCRYPT_PAD_PKCS1,
                );
                if hr != 0 {
                    return Err(format!("Windows (CNG) không ký được: 0x{:08x}", hr as u32));
                }
                let mut sig = vec![0u8; len as usize];
                let hr = NCryptSignHash(
                    key,
                    pad,
                    digest.as_ptr(),
                    32,
                    sig.as_mut_ptr(),
                    len,
                    &mut len,
                    BCRYPT_PAD_PKCS1,
                );
                if hr != 0 {
                    return Err(format!("Windows (CNG) không ký được: 0x{:08x}", hr as u32));
                }
                sig.truncate(len as usize);
                Ok(sig)
            }
        }

        fn sign_capi(&self, prov: usize, spec: u32, digest: &[u8; 32]) -> Result<Vec<u8>, String> {
            // SAFETY: `prov` is a live HCRYPTPROV; the hash handle is destroyed on every path
            // after creation; buffers are live locals of the stated sizes.
            unsafe {
                if let Some(pin) = &self.pin {
                    let mut p = pin.as_bytes().to_vec();
                    p.push(0);
                    let param = if spec == AT_SIGNATURE {
                        PP_SIGNATURE_PIN
                    } else {
                        PP_KEYEXCHANGE_PIN
                    };
                    CryptSetProvParam(prov, param, p.as_ptr(), 0);
                }
                let mut hash: usize = 0;
                if CryptCreateHash(prov, CALG_SHA_256, 0, 0, &mut hash) == 0 {
                    return Err(format!(
                        "phần mềm token (CSP) không hỗ trợ SHA-256: {}",
                        last_error()
                    ));
                }
                let out = capi_sign_hash(hash, spec, digest);
                CryptDestroyHash(hash);
                out
            }
        }
    }
}

#[cfg(not(windows))]
mod imp {
    pub enum Key {}

    impl Key {
        pub fn find(_cert_der: &[u8], _pin: Option<&str>) -> Option<Key> {
            None
        }

        pub fn sign(&self, _digest: &[u8; 32]) -> Result<Vec<u8>, String> {
            match *self {}
        }
    }
}
