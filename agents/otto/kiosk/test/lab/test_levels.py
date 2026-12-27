"""
Headless regression test for Otto Circuit Lab.
Solves every puzzle level with a known-good circuit, runs the in-page test harness,
and plays through every lesson (discover all combos + answer quiz).

Run:  pip install playwright && python -m playwright install chromium
      python kiosk/test/lab/test_levels.py            (uses bundled chromium)
      CHROME=/usr/bin/google-chrome python kiosk/test/lab/test_levels.py
"""
import os, sys, pathlib
from playwright.sync_api import sync_playwright

PAGE = pathlib.Path(__file__).resolve().parents[2] / "public" / "lab" / "circuit" / "index.html"

# level index -> (gates to add, wires to add). Node ids: in_<key>, L1/L2, gates by given id.
SOLUTIONS = {
    0:  ([], [("in_A","L1",0)]),
    1:  ([], [("in_A","L1",0),("in_A","L2",0)]),
    3:  ([("a1","AND"),("a2","AND")], [("in_A","a1",0),("in_B","a1",1),("a1","a2",0),("in_C","a2",1),("a2","L1",0)]),
    5:  ([("o","OR"),("a","AND")], [("in_A","o",0),("in_B","o",1),("in_A","a",0),("in_B","a",1),("o","L1",0),("a","L2",0)]),
    7:  ([("n","NOT"),("a","AND"),("n2","NOT")], [("in_D","n",0),("n","a",0),("in_M","a",1),("a","L1",0),("a","n2",0),("n2","L2",0)]),
    9:  ([("n","NOT")], [("in_O","L1",0),("in_O","n",0),("n","L1",1),("in_N","L2",0),("in_N","L2",2)]),
    10: ([("o","OR"),("a1","AND"),("n","NOT"),("a2","AND")],
         [("in_A","o",0),("in_B","o",1),("in_A","a1",0),("in_B","a1",1),("a1","n",0),("o","a2",0),("n","a2",1),("a2","L1",0)]),
    11: ([("o","OR"),("a1","AND"),("n","NOT"),("a2","AND")],
         [("in_A","o",0),("in_B","o",1),("in_A","a1",0),("in_B","a1",1),("a1","n",0),("o","a2",0),("n","a2",1),("a2","L1",0),("a1","L2",0)]),
}

def main():
    fails = 0
    with sync_playwright() as p:
        kw = {"executable_path": os.environ["CHROME"]} if os.environ.get("CHROME") else {}
        b = p.chromium.launch(**kw)
        pg = b.new_page(viewport={"width":1280,"height":720})
        errs = []; pg.on("pageerror", lambda e: errs.append(str(e)))
        pg.goto(PAGE.as_uri()); pg.wait_for_timeout(300)
        pg.evaluate("previewAll = true")
        n_levels = pg.evaluate("LEVELS.length")
        for i in range(n_levels):
            kind = pg.evaluate(f"LEVELS[{i}].kind")
            pg.evaluate(f"loadLevel({i})")
            if kind == "lesson":
                # walk every input combination, then answer the quiz correctly
                pg.evaluate("""combos().forEach(c=>{ state.sw={...c}; render(); })""")
                for _ in range(pg.evaluate("lv().quiz.length")):
                    a = pg.evaluate("lv().quiz[state.quizI].a")
                    pg.click(f"#quiz [data-opt='{a}']")
                ok = pg.evaluate("state.solved")
            elif kind == "puzzle":
                if i not in SOLUTIONS: print(f"[{i}] no solution recorded"); fails += 1; continue
                gates, wires = SOLUTIONS[i]
                js = "".join(f"state.nodes.push({{id:'{g}',type:'{t}',x:300,y:100}});" for g,t in gates)
                js += "".join(f"state.wires.push({{from:'{f}',to:'{t}',port:{p}}});" for f,t,p in wires)
                pg.evaluate(js + "render();")
                pg.evaluate("runTest()")
                pg.wait_for_function("!testing", timeout=15000)
                ok = pg.evaluate("state.solved")
            else:
                ok = True
            title = pg.evaluate(f"LEVELS[{i}].title")
            print(f"[{i:2}] {'PASS' if ok else 'FAIL'}  {kind:7} {title}")
            fails += 0 if ok else 1
        if errs: print("JS errors:", errs); fails += 1
        b.close()
    sys.exit(1 if fails else 0)

if __name__ == "__main__":
    main()
