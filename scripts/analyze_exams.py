"""Frequency study over the 国考 行测 papers in the GitHub mirror.

Downloads one paper per year (副省级 > 地市级 > 行政执法 > other), extracts text,
splits questions with the same rules as the plugin, then counts:
  - questions per year per module
  - keyword hits per micro-skill (coarse, and reported as such)

Writes D:\\focus-loop\\_analysis\\result.json and prints a short summary.
"""
import json
import os
import re
import sys
import urllib.parse
import urllib.request

ROOT = r"D:\focus-loop"
VENDOR = os.path.join(ROOT, "vendor", "py")
OUT = os.path.join(ROOT, "_analysis")
PDF_DIR = os.path.join(OUT, "pdf")
TXT_DIR = os.path.join(OUT, "txt")
sys.path.insert(0, VENDOR)
for path in (OUT, PDF_DIR, TXT_DIR):
    os.makedirs(path, exist_ok=True)

REPO = "DaleksInGHB/gwy"
DIR = "国考/试卷"
API = "https://api.github.com/repos/%s/contents/" % REPO


def fetch(url, accept, timeout=180):
    req = urllib.request.Request(url, headers={"Accept": accept, "User-Agent": "focus-loop-analysis"})
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        return resp.read()


def listing():
    raw = fetch(API + urllib.parse.quote(DIR) + "?ref=main", "application/vnd.github+json", 60)
    return json.loads(raw)


MODULE_HEAD = re.compile(
    r"^(?:第[一二三四五六七八九十]+部分\s*[、.．]?\s*|[一二三四五六七八九十]+[、.．]\s*)"
    r"(常识判断|言语理解|数量关系|判断推理|资料分析)"
)
OPTION_MARK = re.compile(r"(?:^|\s)([ABCD])[、.．]\s*")

SKILL_KEYWORDS = {
    "资料分析": {
        "增长率": ["增长率", "增幅", "增速"],
        "增长量": ["增长量", "增加量", "增长了"],
        "比重": ["比重", "占比", "构成"],
        "平均数倍数": ["平均", "人均", "倍数", "倍"],
        "间隔年均": ["间隔", "年均", "平均每年"],
        "综合图表": ["下列说法", "能够推出", "表中", "图中"],
    },
    "判断推理": {
        "图形": ["图形", "由几个", "交点", "对称", "叠"],
        "定义": ["定义", "属于", "不属于"],
        "类比": ["对于", "相当于", "关系最为相似"],
        "逻辑": ["如果", "只有", "推出", "削弱", "加强", "反驳"],
    },
    "言语理解": {
        "逻辑填空": ["填入", "划横线", "最恰当"],
        "主旨意图": ["主要说明", "意在", "主旨", "概括最准确"],
        "细节标题": ["符合文意", "标题", "理解正确"],
        "语句排序填空": ["排序", "填入划横线", "下文", "衔接最恰当"],
    },
    "数量关系": {
        "工程行程": ["工程", "速度", "行驶", "相遇", "追及"],
        "经济利润": ["利润", "成本", "售价", "打折"],
        "排列组合概率": ["排列", "组合", "概率", "多少种"],
        "几何容斥最值": ["面积", "周长", "体积", "至少", "最多", "集合"],
    },
    "常识判断": {
        "政治": ["党", "人大", "会议", "政策"],
        "法律": ["法", "条例", "规定", "权利"],
        "经济科技": ["经济", "科技", "发明", "能源"],
        "人文地理": ["历史", "文化", "地理", "气候"],
    },
}


def sanitize(text):
    """pypdf can emit lone surrogates; drop them instead of failing the whole run."""
    return text.encode("utf-8", "ignore").decode("utf-8", "ignore")


def split_questions(text):
    clean = re.sub(r"\[\[p\d+\]\]", "\n", text).replace("\r", "")
    lines = [line.strip() for line in clean.split("\n")]
    questions = []
    module = ""
    bucket = None

    def flush():
        nonlocal bucket
        if bucket is None:
            return
        body = "\n".join(bucket["lines"])
        marks = list(OPTION_MARK.finditer(body))
        if len(marks) >= 3:
            stem = body[: marks[0].start()].strip()
            if module != "" and len(stem) >= 10:
                questions.append({"module": module, "no": bucket["no"], "stem": stem})
        bucket = None

    for line in lines:
        if line == "":
            continue
        head = MODULE_HEAD.match(line)
        if head:
            flush()
            module = head.group(1)
            continue
        start = re.match(r"^(\d{1,3})(?:[、.．]|\s)\s*(.*)$", line)
        if start and module != "":
            flush()
            bucket = {"no": int(start.group(1)), "lines": [start.group(2)]}
            continue
        if bucket is not None:
            bucket["lines"].append(line)
    flush()
    return questions


def pick_papers(entries):
    pdfs = [item for item in entries if item["type"] == "file" and item["name"].lower().endswith(".pdf")]
    by_year = {}
    for item in pdfs:
        match = re.search(r"(20\d{2})", item["name"])
        if match is None:
            continue
        year = int(match.group(1))
        score = 0
        if "副省" in item["name"]:
            score = 3
        elif "地市" in item["name"] or "市地" in item["name"]:
            score = 2
        elif "行政" in item["name"]:
            score = 1
        if "回忆" in item["name"]:
            score -= 1
        if year not in by_year or score > by_year[year]["score"]:
            by_year[year] = {"score": score, "item": item}
    return [(year, entry["item"]) for year, entry in sorted(by_year.items(), reverse=True)]


def main():
    entries = listing()
    picks = pick_papers(entries)[:15]
    print("papers:", ", ".join(str(year) for year, _ in picks), flush=True)

    result = {"papers": [], "modules": {}, "skills": {}, "totalQuestions": 0}
    for year, item in picks:
        try:
            name = item["name"]
            pdf_path = os.path.join(PDF_DIR, "%d.pdf" % year)
            txt_path = os.path.join(TXT_DIR, "%d.txt" % year)
            if not os.path.exists(txt_path):
                if not os.path.exists(pdf_path):
                    url = API + urllib.parse.quote(item["path"]) + "?ref=main"
                    with open(pdf_path, "wb") as handle:
                        handle.write(fetch(url, "application/vnd.github.raw", 300))
                from pypdf import PdfReader

                reader = PdfReader(pdf_path)
                text = sanitize("\n".join((page.extract_text() or "") for page in reader.pages))
                with open(txt_path, "w", encoding="utf-8") as handle:
                    handle.write(text)
            with open(txt_path, "r", encoding="utf-8") as handle:
                text = handle.read()

            questions = split_questions(text)
            per_module = {}
            for question in questions:
                per_module[question["module"]] = per_module.get(question["module"], 0) + 1
                for skill, words in SKILL_KEYWORDS.get(question["module"], {}).items():
                    if any(word in question["stem"] for word in words):
                        key = question["module"] + "|" + skill
                        result["skills"][key] = result["skills"].get(key, 0) + 1
                        break
            result["papers"].append({"year": year, "name": name, "questions": len(questions), "modules": per_module})
            result["totalQuestions"] += len(questions)
            for module, count in per_module.items():
                result["modules"][module] = result["modules"].get(module, 0) + count
            print("  %d: %d questions %s" % (year, len(questions), per_module), flush=True)
        except Exception as exc:  # noqa: BLE001
            print("  %d: FAILED %s: %s" % (year, type(exc).__name__, str(exc)[:120]), flush=True)

    with open(os.path.join(OUT, "result.json"), "w", encoding="utf-8") as handle:
        json.dump(result, handle, ensure_ascii=False, indent=2)
    print("TOTAL", result["totalQuestions"], flush=True)
    print("MODULES", result["modules"], flush=True)


if __name__ == "__main__":
    main()
