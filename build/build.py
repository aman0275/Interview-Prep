"""Assemble the study site: modules/*.md + build/template.html -> index.html."""
import json
import math
import pathlib
import re
import subprocess

ROOT = pathlib.Path(__file__).resolve().parent.parent
MODULES = sorted((ROOT / "modules").glob("*.md"))

SHORT = {
    "00-start": "Start here", "01-messaging": "Messaging basics", "02-kafka": "Kafka",
    "03-aws-messaging": "AWS messaging", "04-brokers-compared": "Brokers compared",
    "05-distributed-fundamentals": "Distributed fundamentals", "06-distributed-patterns": "Distributed patterns",
    "07-scaling": "Scaling", "08-caching-redis": "Caching and Redis", "09-rate-limiting": "Rate limiting",
    "10-databases": "Databases", "11-database-scaling": "Database scaling", "12-reliability": "Reliability",
    "13-k8s-architecture": "K8s architecture", "14-k8s-workloads": "K8s workloads",
    "15-k8s-operations": "K8s operations", "16-k8s-ecosystem": "K8s ecosystem", "17-karpenter": "Karpenter",
    "18-helm-kustomize": "Helm and Kustomize", "19-terraform": "Terraform", "20-cicd": "CI/CD",
    "21-aws": "AWS core", "22-observability": "Observability", "23-backend": "Backend",
    "24-system-design": "System design", "25-senior-questions": "Senior questions", "26-question-bank": "Question bank",
}


def week(n: int) -> int:
    return 1 if n <= 6 else 2 if n <= 12 else 3 if n <= 18 else 4


rendered = json.loads(subprocess.run(
    ["node", str(ROOT / "build" / "render.mjs"), *map(str, MODULES)],
    check=True, capture_output=True, text=True).stdout)

mods, blocks, words, scen_total = [], [], 0, 0
for path in MODULES:
    text = path.read_text(encoding="utf-8")
    assert "</script" not in text.lower(), path
    mid = path.stem
    title = re.search(r"^# (.+)$", text, re.M).group(1).strip()
    w = len(text.split())
    scen = text.count('<details class="q">')
    words += w
    scen_total += scen
    mods.append({"id": mid, "title": title, "short": SHORT[mid], "week": week(int(mid[:2])),
                 "mins": max(3, round(w / 200)), "scen": scen})
    blocks.append(f'<template id="md-{mid}">\n{rendered[mid]}\n</template>')

html = (ROOT / "build" / "template.html").read_text(encoding="utf-8")
html = (html.replace("__MODS__", json.dumps(mods, ensure_ascii=False))
            .replace("__MD__", "\n".join(blocks))
            .replace("__SCEN__", str(scen_total))
            .replace("__HOURS__", str(math.ceil(words / 200 / 60))))
(ROOT / "index.html").write_text(html, encoding="utf-8")
print(f"{len(mods)} modules, {words} words, {scen_total} scenarios, {len(html)//1024} KB")
