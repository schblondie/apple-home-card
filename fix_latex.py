import pathlib, re, subprocess, sys

reps = [
    (r'\\vert(?:\{\s*\})?\s*\\vert(?:\{\s*\})?', '||'),
    (r'\\vert(?:\{\s*\})?', '|'),
    (r'\\&', '&'),
    (r'\\%', '%'),
    (r'\\#', '#'),
    (r'\\_', '_'),
    (r'\\lt\b', '<'),
    (r'\\gt\b', '>'),
    (r'\\le\b', '<='),
    (r'\\ge\b', '>='),
    (r'\\neq\b', '!='),
    (r'\\times\b', '×'),
    (r'\\text\{([^}]*)\}', r'\1'),
]

for f in sorted(pathlib.Path('src').glob('[0-9][0-9]_*.js')):
    txt = f.read_text(encoding='utf-8')
    new = txt
    for pat, repl in reps:
        new = re.sub(pat, repl, new)
    if new != txt:
        f.write_text(new, encoding='utf-8')
        print('Gefixt:', f.name)

sys.exit(subprocess.call([sys.executable, 'build.py']))