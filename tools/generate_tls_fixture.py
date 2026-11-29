"""
Generates the synthetic loopback TLS certificate and private key fixture for tests.
SYNAPSE LAB TEST MATERIAL ONLY - DO NOT USE IN PRODUCTION OR PUBLIC NETWORKS.

Usage:
    python tools/generate_tls_fixture.py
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
// Regenerate via: python tools/generate_tls_fixture.py

export const TLS_TEST_FIXTURE = Object.freeze({{
  key: Buffer.from({repr(key_pem)}),
  cert: Buffer.from({repr(cert_pem)}),
}});
"""
    OUTPUT_FILE.parent.mkdir(parents=True, exist_ok=True)
    OUTPUT_FILE.write_text(content, encoding="utf-8")
    print(f"Generated {OUTPUT_FILE}")

if __name__ == "__main__":
    generate_fixture()
