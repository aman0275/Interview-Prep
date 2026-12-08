"""Assemble the study site: every track's markdown + build/template.html -> index.html.

Tracks:
- core:   modules/*.md (fixed content, grouped by week)
- sd:     tracks/system-design/*.md (grouped by day)
- java:   tracks/java/*.md (grouped by day)
- ai:     tracks/ai/*.md (grouped by day)

New-track modules carry `<!-- day: N | short: Label -->` on the line after the title.
"""
import json
import math
import pathlib
import re
import subprocess

ROOT = pathlib.Path(__file__).resolve().parent.parent

CORE_SHORT = {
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

TRACKS = [
    {"id": "core", "name": "Backend and infrastructure", "tab": "Backend & infra", "dir": "modules", "unit": "Week",
     "blurb": "Kafka, SQS, distributed systems, databases, Kubernetes, Karpenter, Helm, Terraform, AWS and observability.",
     "groups": {1: "Messaging and distributed systems", 2: "Scaling and data",
                3: "Kubernetes and platform", 4: "Infrastructure, AWS and design"}},
    {"id": "sd", "name": "System design", "tab": "System design", "dir": "tracks/system-design", "unit": "Day",
     "blurb": "From the interview framework and building blocks to full designs of WhatsApp, Instagram, Netflix, Uber, payments and more.",
     "groups": {1: "Interview game plan", 2: "Principles and networking", 3: "Real-time and the edge",
                4: "Storing and scaling data", 5: "Distributed toolkit", 6: "Architecture and data pipelines",
                7: "Patterns and technologies", 8: "Warm-up designs", 9: "Messaging designs",
                10: "Feeds and media", 11: "Location and money", 12: "Bookings and files",
                13: "Infrastructure designs", 14: "Analytics and collaboration", 15: "Mock interviews"}},
    {"id": "java", "name": "Java", "tab": "Java", "dir": "tracks/java", "unit": "Day",
     "blurb": "Modern Java, collections, the JVM and GC, concurrency, Spring Boot internals, JPA and production troubleshooting at senior depth.",
     "groups": {1: "Language and collections", 2: "JVM and garbage collection", 3: "Concurrency",
                4: "Spring Boot internals", 5: "Data access", 6: "Production services",
                7: "Performance and design", 8: "Mock round"}},
    {"id": "ai", "name": "AI and LLMs", "tab": "AI & LLMs", "dir": "tracks/ai", "unit": "Day",
     "blurb": "LLM fundamentals, RAG, agents, LLMs in production, ML systems and AI system design, for a backend engineer who has shipped them.",
     "groups": {1: "LLM foundations", 2: "Retrieval and RAG", 3: "Agents", 4: "LLMs in production",
                5: "ML systems", 6: "AI system design and mock"}},
]

tracks = [t for t in TRACKS if (ROOT / t["dir"]).is_dir() and any((ROOT / t["dir"]).glob("*.md"))]
files = [(t, p) for t in tracks for p in sorted((ROOT / t["dir"]).glob("*.md"))]

proc = subprocess.run(["node", str(ROOT / "build" / "render.mjs"), *[str(p) for _, p in files]],
                      capture_output=True, text=True)
if proc.stderr:
    print(proc.stderr, end="")
proc.check_returncode()
rendered = json.loads(proc.stdout)

mods, blocks, words, scen_total = [], [], 0, 0
for t, path in files:
    text = path.read_text(encoding="utf-8")
    assert "</script" not in text.lower(), path
    mid = path.stem
    title = re.search(r"^# (.+)$", text, re.M).group(1).strip()
    w = len(text.split())
    scen = text.count('<details class="q">')
    words += w
    scen_total += scen
    if t["id"] == "core":
        n = int(mid[:2])
        grp, short = (1 if n <= 6 else 2 if n <= 12 else 3 if n <= 18 else 4), CORE_SHORT[mid]
    else:
        meta = re.search(r"<!--\s*day:\s*(\d+)\s*\|\s*short:\s*(.+?)\s*-->", text)
        assert meta, f"{path}: missing <!-- day: N | short: ... --> line"
        grp, short = int(meta.group(1)), meta.group(2)
        assert grp in t["groups"], f"{path}: day {grp} has no title in build.py"
    mods.append({"id": mid, "title": title, "short": short, "track": t["id"], "grp": grp,
                 "mins": max(3, round(w / 200)), "scen": scen})
    blocks.append(f'<template id="md-{mid}">\n{rendered[mid]}\n</template>')

track_meta = [{k: t[k] for k in ("id", "name", "tab", "unit", "blurb")} | {"groups": {str(k): v for k, v in t["groups"].items()}}
              for t in tracks]

html = (ROOT / "build" / "template.html").read_text(encoding="utf-8")
html = (html.replace("__MODS__", json.dumps(mods, ensure_ascii=False))
            .replace("__TRACKS__", json.dumps(track_meta, ensure_ascii=False))
            .replace("__MD__", "\n".join(blocks))
            .replace("__NMODS__", str(len(mods)))
            .replace("__NTRACKS__", str(len(tracks)))
            .replace("__SCEN__", str(scen_total))
            .replace("__HOURS__", str(math.ceil(words / 200 / 60))))
(ROOT / "index.html").write_text(html, encoding="utf-8")
per = ", ".join(f"{t['id']} {sum(1 for m in mods if m['track'] == t['id'])}" for t in tracks)
print(f"{len(mods)} modules ({per}), {words} words, {scen_total} scenarios, {len(html)//1024} KB")
