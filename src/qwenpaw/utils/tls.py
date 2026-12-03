# -*- coding: utf-8 -*-
"""TLS helpers for serving the QwenPaw console over HTTPS.

QwenPaw's HTTP listeners are plain TCP sockets handed to uvicorn.  The
console is also the OAuth callback target for the AgentScope Platform
relay enrollment, which requires an ``https://`` origin unless the host
is loopback.  This module provides:

* :func:`resolve_tls` — build a uvicorn ``ssl_context`` from user supplied
  key/cert pairs, or a self-signed certificate generated on the fly.
* :func:`generate_self_signed_cert` — create a throwaway CA + leaf pair
  (SANs for the loopback family) suitable for local-only access.

All certificate material is produced via ``cryptography`` (already a hard
dependency of the distribution) and persisted under the working dir so
a restart reuses the same key instead of invalidating browser trust.
"""

from __future__ import annotations

import ipaddress
import logging
import os
import ssl
from datetime import datetime, timedelta, timezone
from typing import Any, Optional, Sequence, Tuple

logger = logging.getLogger(__name__)

ENV_KEY = "QWENPAW_TLS_KEY_FILE"
ENV_CERT = "QWENPAW_TLS_CERT_FILE"
ENV_DIR = "QWENPAW_TLS_DIR"

# Hosts / networks the generated self-signed cert will be valid for.  They
# mirror the loopback whitelist used elsewhere (see utils/http.py) so the
# browser actually accepts the certificate for these origins.
_SELF_SIGNED_SAN_HOSTS: Tuple[str, ...] = (
    "localhost",
    "127.0.0.1",
    "::1",
)


def _loopback_ip_sans() -> Tuple[Any, ...]:
    """SAN IP entries for the loopback family the cert should cover."""
    try:
        from cryptography import x509
    except Exception:
        return ()
    try:
        return (
            x509.IPAddress(ipaddress.IPv4Address("127.0.0.1")),
            x509.IPAddress(ipaddress.IPv6Address("::1")),
        )
    except Exception:
        return ()


def _default_tls_dir() -> str:
    """Directory that holds the generated key/cert.

    Respects ``QWENPAW_TLS_DIR`` first, otherwise falls back to
    ``$WORKING_DIR/tls`` so the key survives restarts.
    """
    override = os.environ.get(ENV_DIR, "").strip()
    if override:
        return override
    try:
        from ..constant import WORKING_DIR

        return os.path.join(str(WORKING_DIR), "tls")
    except Exception:  # pragma: no cover - constant import order edge
        return os.path.join(os.path.expanduser("~"), ".qwenpaw", "tls")


def _default_paths() -> Tuple[str, str]:
    base = _default_tls_dir()
    os.makedirs(base, exist_ok=True)
    key = os.path.join(base, "qwenpaw.local.key")
    cert = os.path.join(base, "qwenpaw.local.crt")
    return key, cert


def generate_self_signed_cert(
    key_path: str,
    cert_path: str,
    *,
    valid_days: int = 825,
    cn: str = "QwenPaw Local",
    hosts: Optional[Sequence[str]] = None,
) -> None:
    """Generate a throwaway CA + self-signed leaf into key/cert paths.

    The CA key is written alongside as ``{stem}.ca.key`` and the CA cert
    as ``{stem}.ca.pem`` when the parent dir is writable; the generated
    leaf is self-sufficient for TLS and does not need to chain back to
    the CA on the wire (uvicorn only serves the leaf).
    """
    try:
        from cryptography import x509
        from cryptography.hazmat.primitives import hashes, serialization
        from cryptography.hazmat.primitives.asymmetric import ec
        from cryptography.x509.oid import NameOID
    except Exception as exc:
        raise RuntimeError(
            "cryptography package is required to self-sign; install it "
            "with `pip install cryptography`",
        ) from exc

    os.makedirs(os.path.dirname(os.path.abspath(key_path)), exist_ok=True)

    host_names: Sequence[str] = list(hosts) if hosts else list(
        _SELF_SIGNED_SAN_HOSTS,
    )
    ip_sans = _loopback_ip_sans()

    # --- CA (issuer identity only; we do not build a chain on the wire) ---
    ca_key = ec.generate_private_key(ec.SECP256R1())
    ca_name = x509.Name(
        [
            x509.NameAttribute(NameOID.COUNTRY_NAME, "CN"),
            x509.NameAttribute(NameOID.ORGANIZATION_NAME, "QwenPaw"),
            x509.NameAttribute(NameOID.COMMON_NAME, "QwenPaw Local CA"),
        ],
    )
    now = datetime.now(timezone.utc)
    ca_cert = (
        x509.CertificateBuilder()
        .subject_name(ca_name)
        .issuer_name(ca_name)
        .public_key(ca_key.public_key())
        .serial_number(x509.random_serial_number())
        .not_valid_before(now - timedelta(days=1))
        .not_valid_after(now + timedelta(days=3650))
        .add_extension(x509.BasicConstraints(ca=True, path_length=None), critical=True)
        .sign(ca_key, hashes.SHA256())
    )
    ca_pem_path = os.path.splitext(key_path)[0] + ".ca.pem"
    ca_key_path = os.path.splitext(key_path)[0] + ".ca.key"
    with open(ca_pem_path, "wb") as fh:
        fh.write(ca_cert.public_bytes(serialization.Encoding.PEM))
    with open(ca_key_path, "wb") as fh:
        fh.write(
            ca_key.private_bytes(
                encoding=serialization.Encoding.PEM,
                format=serialization.PrivateFormat.PKCS8,
                encryption_algorithm=serialization.NoEncryption(),
            ),
        )

    # --- leaf ---
    leaf_key = ec.generate_private_key(ec.SECP256R1())
    leaf_name = x509.Name(
        [
            x509.NameAttribute(NameOID.COUNTRY_NAME, "CN"),
            x509.NameAttribute(NameOID.ORGANIZATION_NAME, "QwenPaw"),
            x509.NameAttribute(NameOID.COMMON_NAME, cn),
        ],
    )
    san_entries = [x509.DNSName(host) for host in host_names] + list(ip_sans)
    leaf_cert = (
        x509.CertificateBuilder()
        .subject_name(leaf_name)
        .issuer_name(ca_name)
        .public_key(leaf_key.public_key())
        .serial_number(x509.random_serial_number())
        .not_valid_before(now - timedelta(days=1))
        .not_valid_after(now + timedelta(days=valid_days))
        .add_extension(
            x509.KeyUsage(
                digital_signature=True,
                key_encipherment=True,
                content_commitment=False,
                data_encipherment=False,
                key_agreement=False,
                key_cert_sign=False,
                crl_sign=False,
                encipher_only=False,
                decipher_only=False,
            ),
            critical=True,
        )
        .add_extension(
            x509.ExtendedKeyUsage([x509.oid.ExtendedKeyUsageOID.SERVER_AUTH]),
            critical=False,
        )
        .add_extension(x509.SubjectAlternativeName(san_entries), critical=False)
        .sign(ca_key, hashes.SHA256())
    )

    with open(cert_path, "wb") as fh:
        fh.write(leaf_cert.public_bytes(serialization.Encoding.PEM))
    with open(key_path, "wb") as fh:
        fh.write(
            leaf_key.private_bytes(
                encoding=serialization.Encoding.PEM,
                format=serialization.PrivateFormat.PKCS8,
                encryption_algorithm=serialization.NoEncryption(),
            ),
        )
    logger.info(
        "generated self-signed TLS material: cert=%s key=%s ca=%s",
        cert_path,
        key_path,
        ca_pem_path,
    )


def _load_ctx(key_file: str, cert_file: str) -> ssl.SSLContext:
    ctx = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    ctx.load_cert_chain(certfile=cert_file, keyfile=key_file)
    return ctx


def resolve_tls() -> Optional[ssl.SSLContext]:
    """Return an ``ssl.SSLContext`` or ``None``.

    ``QWENPAW_KEY_FILE`` and ``QWENPAW_CERT_FILE`` are **optional** —
    when omitted, the caller sets ``QWENPAW_TLS`` to enable HTTPS and
    the self-signed pair under the default TLS dir is used instead.

    Resolution order:

    1. ``QWENPAW_TLS_KEY_FILE`` + ``QWENPAW_TLS_CERT_FILE`` (PEM files)
       are loaded directly (only if at least one is set).
    2. Otherwise, if key/cert already exist under the default TLS dir
       (``$WORKING_DIR/tls/`` or ``~/.qwenpaw/tls/``), those are used.
    3. Otherwise a fresh self-signed pair is generated on the fly and
       written to the default location.

    A warning is logged every time a self-signed cert is (re)used.
    """
    key_file = os.environ.get(ENV_KEY, "").strip()
    cert_file = os.environ.get(ENV_CERT, "").strip()

    if key_file or cert_file:
        missing = [p for p in (key_file, cert_file) if not p]
        if missing:
            raise ValueError(
                "Both QWENPAW_TLS_KEY_FILE and QWENPAW_TLS_CERT_FILE must be "
                "set together; missing: " + ", ".join(missing),
            )
        if not (os.path.isfile(key_file) and os.path.isfile(cert_file)):
            raise ValueError(
                "TLS key/cert files not found: "
                f"{key_file!s} / {cert_file!s}",
            )
        logger.warning(
            "serving HTTPS with user-supplied key/cert: %s / %s",
            key_file,
            cert_file,
        )
        return _load_ctx(key_file, cert_file)

    default_key, default_cert = _default_paths()
    if not (os.path.isfile(default_key) and os.path.isfile(default_cert)):
        generate_self_signed_cert(default_key, default_cert)
    logger.warning(
        "serving HTTPS with self-signed cert under %s; "
        "browsers will show a security warning until the cert is trusted",
        os.path.dirname(default_cert),
    )
    return _load_ctx(default_key, default_cert)
