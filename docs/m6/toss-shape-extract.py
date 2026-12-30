# Regenerates toss-shape.json from the public Toss OpenAPI spec.
# usage: curl -sS -o spec.json https://openapi.tossinvest.com/openapi-docs/latest/openapi.json
#        python3 -I toss-shape-extract.py spec.json toss-shape.json  (copy this file out of docs/ first if -I blocks imports)
# The hand-written sections (errorCodes, enums, rate limits, auth) come from overview.md and are kept in toss-shape.json; this script only rewrites 'endpoints'.
import json,sys
import sys
SPEC=sys.argv[1] if len(sys.argv)>1 else 'spec.json'
OUT=sys.argv[2] if len(sys.argv)>2 else 'toss-shape.json'
s=json.load(open(SPEC))
def r(o):
    while isinstance(o,dict) and '$ref' in o:
        x=s
        for k in o['$ref'].split('/')[1:]: x=x[k]
        o=x
    return o
def name(o): return o['$ref'].split('/')[-1] if isinstance(o,dict) and '$ref' in o else None
def flat(o,seen=()):
    n=name(o); o2=r(o)
    if n in seen: return {'ref':n}
    seen=seen+((n,) if n else ())
    out={}
    if 'allOf' in o2:
        for a in o2['allOf']:
            f=flat(a,seen)
            if isinstance(f,dict) and 'fields' in f: out.setdefault('fields',{}).update(f['fields'])
            else: out.update(f if isinstance(f,dict) else {})
    t=o2.get('type')
    if 'oneOf' in o2 or 'anyOf' in o2:
        br=o2.get('oneOf',o2.get('anyOf'))
        nn=[a for a in br if not (isinstance(a,dict) and a.get('type')=='null')]
        if len(nn)==1 and len(br)==2:
            f=flat(nn[0],seen); f=dict(f); f['nullable']=True
            if 'description' in o2 and 'desc' not in f: f['desc']=o2['description'][:300]
            return f
        out['oneOf']=[flat(a,seen) for a in br]
    if t=='object' or 'properties' in o2:
        req=set(o2.get('required',[]))
        f=out.setdefault('fields',{})
        for k,v in o2.get('properties',{}).items():
            fv=flat(v,seen); 
            if isinstance(fv,dict): fv=dict(fv)
            fv['req']=k in req
            f[k]=fv
        if o2.get('additionalProperties'): out['additionalProperties']=flat(o2['additionalProperties'],seen) if isinstance(o2['additionalProperties'],dict) else True
    elif t=='array':
        out['type']='array'; out['items']=flat(o2['items'],seen)
    else:
        if t: out['type']=t
        for k in('format','enum','nullable','example','pattern','maxLength','minimum','maximum','default'):
            if k in o2: out[k]=o2[k]
    if n: out['schema']=n
    if 'description' in o2 and not out.get('fields') : out['desc']=o2['description'][:300]
    return out
def ep(p,m):
    o=s['paths'][p][m]
    d={'operationId':o.get('operationId'),'tags':o.get('tags'),'summary':o.get('summary')}
    d['params']=[]
    for x in o.get('parameters',[]):
        x=r(x); d['params'].append({'name':x['name'],'in':x['in'],'required':x.get('required',False),'schema':flat(x.get('schema',{}))})
    rb=o.get('requestBody')
    if rb:
        rb=r(rb); d['requestBody']={ct:flat(v.get('schema',{})) for ct,v in rb['content'].items()}
    d['responses']={}
    for c,v in o['responses'].items():
        v2=r(v); e={'desc':v2.get('description','')[:200],'ref':name(v)}
        e['headers']=list(v2.get('headers',{}).keys())
        for ct,cv in v2.get('content',{}).items():
            e[ct]=flat(cv.get('schema',{}))
        d['responses'][c]=e
    d['x']={k:v for k,v in o.items() if k.startswith('x-')}
    return d

def paths(f,pre='',out=None):
    out={} if out is None else out
    if not isinstance(f,dict): return out
    if f.get('type')=='array' and 'items' in f:
        paths(f['items'],pre+'[]',out); return out
    if 'fields' in f:
        for k,v in f['fields'].items():
            p=pre+('.' if pre else '')+k
            if 'fields' in v or v.get('type')=='array':
                if v.get('nullable'): out[p]={'type':'object|null','req':v.get('req')}
                paths(v,p,out)
            else:
                t=v.get('type'); t='|'.join(t) if isinstance(t,list) else t
                if v.get('format'): t+='('+v['format']+')'
                e={'type':t,'req':v.get('req')}
                if 'enum' in v: e['enum']=v['enum']
                if v.get('nullable') : e['nullable']=True
                d=v.get('desc')
                if d: e['desc']=d.replace('\n',' ')[:160]
                out[p]=e
        return out
    if 'oneOf' in f:
        for i,a in enumerate(f['oneOf']): paths(a,pre+f'<{i}>',out)
    return out
READ=[('GET','/api/v1/accounts'),('GET','/api/v1/holdings'),('GET','/api/v1/orders'),('GET','/api/v1/orders/{orderId}'),('GET','/api/v1/buying-power'),('GET','/api/v1/sellable-quantity'),('GET','/api/v1/commissions'),('GET','/api/v1/transactions'),('GET','/api/v1/prices'),('GET','/api/v1/candles'),('GET','/api/v1/exchange-rate'),('GET','/api/v1/market-calendar/US'),('GET','/api/v1/stocks'),('GET','/api/v1/conditional-orders'),('GET','/api/v1/conditional-orders/{conditionalOrderId}')]
out={'specVersion':s['info']['version'],'source':'https://openapi.tossinvest.com/openapi-docs/latest/openapi.json','servers':[x['url'] for x in s['servers']],'endpoints':{}}
for m,p in READ:
    d=ep(p,m.lower())
    e={'operationId':d['operationId'],'params':[{'name':x['name'],'in':x['in'],'required':x['required'],'type':x['schema'].get('type'),'enum':x['schema'].get('enum'),'format':x['schema'].get('format'),'default':x['schema'].get('default')} for x in d['params']],'ok':paths(d['responses']['200'].get('application/json',{})), 'errors':{c:v['ref'] or v['desc'][:80] for c,v in d['responses'].items() if c!='200'}}
    out['endpoints'][f'{m} {p}']=e

import hashlib
sh=out
for e in sh['endpoints'].values():
    for v in e['ok'].values():
        if 'desc' in v: v['desc']=v['desc'][:100]
        if v.get('req') is None: v.pop('req')
        if not v.get('nullable'): v.pop('nullable',None)
    for p in e['params']:
        if p.get('default') is None: p.pop('default',None)

try:
    with open(OUT, encoding='utf-8') as f:
        old = json.load(f)
except FileNotFoundError:
    old = {}
if not isinstance(old, dict):
    raise ValueError(f'{OUT}: expected a JSON object')
for k,e in sh['endpoints'].items():
    g=old.get('endpoints',{}).get(k,{}).get('rateGroup')
    if g: e['rateGroup']=g
with open(SPEC, 'rb') as f:
    spec_sha = hashlib.sha256(f.read()).hexdigest()
old.update({'specVersion':s['info']['version'],'specSha256':spec_sha,'endpoints':sh['endpoints']})
with open(OUT, 'w', encoding='utf-8') as f:
    json.dump(old, f, ensure_ascii=False, indent=1)
print(old['specVersion'],old['specSha256'])
