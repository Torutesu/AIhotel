import os,re,tempfile
key=os.environ['ANTHROPIC_API_KEY']
if not re.fullmatch(r'sk-ant-[a-zA-Z0-9_-]{25,}',key):raise SystemExit(1)
with tempfile.NamedTemporaryFile(dir='/run/revest-claude',mode='w',delete=False) as f:
 f.write('ANTHROPIC_API_KEY='+key+'\n')
os.replace(f.name,'/run/revest-claude/key')
