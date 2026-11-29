"""
Generates the synthetic loopback TLS certificate and private key fixture for tests.
SYNAPSE LAB TEST MATERIAL ONLY - DO NOT USE IN PRODUCTION OR PUBLIC NETWORKS.

Maintainer-only regeneration (not needed for running tests):
    # Use an isolated environment and an owner-reviewed cryptography version.
    python -m pip install cryptography==46.0.4
    python tools/generate_tls_fixture.py

The optional third-party cryptography package is not part of Python's standard
library. No Python package or OpenSSL executable is required by Node tests.
The procedure creates a fresh random key and serial, not byte-identical output.
This known synthetic self-signed certificate is used as the explicit trust
anchor for individual loopback requests only, never as a system CA. CA=true
is retained for compatibility with the existing direct-trust fixture.
Validity: 2026-01-01 through 2046-01-01 UTC. Review annually and regenerate
before expiry (or if format/runtime compatibility changes); update dates,
review the generated diff and rerun positive and negative TLS tests.
Never use the fixture key or certificate outside isolated loopback tests.
"""
import datetime
import ipaddress
from pathlib import Path
from cryptography import x509
from cryptography.hazmat.primitives import hashes
from cryptography.hazmat.primitives.asymmetric import rsa
from cryptography.hazmat.primitives import serialization
from cryptography.x509.oid import NameOID

ROOT = Path(__file__).resolve().parents[1]
OUTPUT_FILE = ROOT / "tests" / "support" / "tls-fixture.mjs"

def generate_fixture():
    private_key = rsa.generate_private_key(
        public_exponent=65537,
        key_size=2048,
    )

    subject = issuer = x509.Name([
        x509.NameAttribute(NameOID.COMMON_NAME, "127.0.0.1"),
    ])

    cert = (
        x509.CertificateBuilder()
        .subject_name(subject)
        .issuer_name(issuer)
        .public_key(private_key.public_key())
        .serial_number(x509.random_serial_number())
        .not_valid_before(datetime.datetime(2026, 1, 1, 0, 0, 0, tzinfo=datetime.timezone.utc))
        .not_valid_after(datetime.datetime(2046, 1, 1, 0, 0, 0, tzinfo=datetime.timezone.utc))
        .add_extension(
            x509.SubjectAlternativeName([
                x509.IPAddress(ipaddress.IPv4Address("127.0.0.1")),
            ]),
            critical=False,
        )
        .add_extension(
            x509.BasicConstraints(ca=True, path_length=None),
            critical=True,
        )
        .sign(private_key, hashes.SHA256())
    )

    key_pem = private_key.private_bytes(
        encoding=serialization.Encoding.PEM,
        format=serialization.PrivateFormat.PKCS8,
        encryption_algorithm=serialization.NoEncryption(),
    ).decode("utf-8")

    cert_pem = cert.public_bytes(
        encoding=serialization.Encoding.PEM,
    ).decode("utf-8")

    content = f"""// Synthetic loopback TLS test fixture for 127.0.0.1.
// SYNAPSE LAB TEST FIXTURE ONLY - NEVER USE IN PRODUCTION OR EXPOSE AS A REAL CREDENTIAL.
// Public synthetic test material; trust only via the individual loopback test request.
// Never install this certificate into a system or shared trust store.
// Regenerate via: python tools/generate_tls_fixture.py

export const TLS_TEST_FIXTURE = Object.freeze({{
  key: {repr(key_pem)},
  cert: {repr(cert_pem)},
}});
"""
    OUTPUT_FILE.parent.mkdir(parents=True, exist_ok=True)
    OUTPUT_FILE.write_text(content, encoding="utf-8")
    print(f"Generated {OUTPUT_FILE}")

if __name__ == "__main__":
    generate_fixture()
