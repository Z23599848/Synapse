"""Phase 0 metadata checks; no product or hardware verification."""
import copy
import json
import re
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
REQUIRED = [
    "README.md", "AGENTS.md", "CONTRIBUTING.md", "SECURITY.md", "GOVERNANCE.md",
    "ROADMAP.md", "docs/vision/CONOPS.md", "docs/requirements/REQUIREMENTS.md",
    "docs/architecture/ARCHITECTURE.md", "docs/protocols/CONTRACTS.md",
    "docs/security/THREAT-MODEL.md", "docs/risk-management/RISKS.md",
    "docs/decisions/0001-foundation.md", "docs/decisions/0002-browser-inference.md",
    "docs/evaluation/PLAN.md", "docs/research/REFERENCES.md",
    "docs/planning/BACKLOG.md", "docs/planning/CI-PLAN.md",
    "specifications/traceability/README.md", ".github/ISSUE_TEMPLATE/engineering-task.md",
    ".github/pull_request_template.md"
]

def validate(registry, mapping):
    errors = []
    requirements = registry.get("requirements", [])
    if registry.get("schema_version") != 1 or not isinstance(requirements, list) or not requirements:
        return ["Invalid registry schema or empty requirements"]
    by_id = {}
    for q in requirements:
        if not isinstance(q, dict):
            errors.append("Non-object requirement")
            continue
        ident = q.get("id", "")
        if not isinstance(ident, str) or not re.fullmatch(r"[A-Z]+-[0-9]{3}", ident):
            errors.append("Invalid requirement ID")
            continue
        if ident in by_id:
            errors.append("Duplicate requirement: " + ident)
        by_id[ident] = q
        for field in ("area", "status", "statement", "verification", "targets"):
            if not isinstance(q.get(field), str) or not q[field].strip():
                errors.append(f"{ident}: missing {field}")
        if not isinstance(q.get("dependencies"), list) or not all(isinstance(d, str) for d in q.get("dependencies", [])):
            errors.append(f"{ident}: invalid dependencies")
    if errors:
        return errors
    visited, visiting = set(), set()
    def visit(ident):
        if ident in visiting:
            errors.append("Dependency cycle at " + ident)
            return
        if ident in visited:
            return
        visiting.add(ident)
        for dep in by_id[ident]["dependencies"]:
            if dep not in by_id:
                errors.append(f"{ident}: unknown dependency {dep}")
            else:
                visit(dep)
        visiting.remove(ident)
        visited.add(ident)
    for ident in by_id:
        visit(ident)
    rows = mapping.get("work_items", [])
    if mapping.get("schema_version") != 1 or not isinstance(rows, list):
        return errors + ["Invalid mapping schema"]
    work, linked, numbers = set(), set(), set()
    for row in rows:
        if not isinstance(row, dict):
            errors.append("Non-object work item")
            continue
        w, rid, number = row.get("work_id"), row.get("requirement_id"), row.get("issue_number")
        if not isinstance(w, str) or not w or w in work:
            errors.append("Missing or duplicate work ID")
            continue
        work.add(w)
        if rid is not None:
            if rid not in by_id:
                errors.append(f"{w}: unknown requirement {rid}")
            linked.add(rid)
        elif not w.startswith("FND-"):
            errors.append(f"{w}: missing requirement")
        if type(number) is not int or number < 1 or number in numbers:
            errors.append(f"{w}: invalid or duplicate issue number")
        else:
            numbers.add(number)
            if row.get("issue_url") != f"https://github.com/Z23599848/Synapse/issues/{number}":
                errors.append(f"{w}: issue URL mismatch")
        if row.get("verification_status") not in ("not_verified", "pass", "fail", "blocked"):
            errors.append(f"{w}: invalid verification status")
        if not isinstance(row.get("evidence"), list) or (row.get("verification_status") == "pass" and not row["evidence"]):
            errors.append(f"{w}: missing verification evidence")
    for ident in sorted(set(by_id) - linked):
        errors.append("Unmapped requirement: " + ident)
    if not {"FND-001", "FND-002"}.issubset(work):
        errors.append("Missing foundation work")
    return errors

def main():
    registry = json.loads((ROOT / "docs/requirements/registry.json").read_text())
    mapping = json.loads((ROOT / "specifications/traceability/issue-map.json").read_text())
    errors = validate(registry, mapping)
    errors += [f"Missing file: {name}" for name in REQUIRED if not (ROOT / name).is_file()]
    if errors:
        raise SystemExit("\n".join(errors))
    bad = copy.deepcopy(registry)
    bad["requirements"].append(copy.deepcopy(bad["requirements"][0]))
    assert any("Duplicate requirement" in e for e in validate(bad, mapping))
    bad = copy.deepcopy(registry)
    q = bad["requirements"][0]
    q["dependencies"] = [q["id"]]
    assert any("Dependency cycle" in e for e in validate(bad, mapping))
    bad = copy.deepcopy(registry)
    bad["requirements"][0]["dependencies"] = ["UNKNOWN-999"]
    assert any("unknown dependency" in e for e in validate(bad, mapping))
    badmap = copy.deepcopy(mapping)
    badmap["work_items"] = [w for w in badmap["work_items"] if w["requirement_id"] != registry["requirements"][0]["id"]]
    assert any("Unmapped requirement" in e for e in validate(registry, badmap))
    print(f"Foundation metadata valid: {len(registry['requirements'])} requirements, {len(mapping['work_items'])} work items; 4 negative checks passed.")

if __name__ == "__main__":
    main()
