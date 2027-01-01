"""Verify packed Android resources, not source filenames (AAPT optimizes paths)."""
import argparse
import hashlib
import json
import struct
import zipfile
from dataclasses import dataclass, field

NONE = 0xFFFFFFFF

def u16(b, p):
    return struct.unpack_from('<H', b, p)[0]

def u32(b, p):
    return struct.unpack_from('<I', b, p)[0]

def chunks(b, start, end):
    p = start
    while p < end:
        t, h, n = struct.unpack_from('<HHI', b, p)
        if h < 8 or n < h or p + n > end:
            raise ValueError('Invalid Android resource chunk')
        yield p, t, h, n
        p += n
    if p != end:
        raise ValueError('Unexpected resource boundary')

def strings(b, p):
    h = u16(b, p + 2)
    count, flags, start = u32(b, p + 8), u32(b, p + 16), u32(b, p + 20)
    out = []
    for i in range(count):
        s = p + start + u32(b, p + h + 4 * i)
        if flags & 0x100:
            s += 2 if b[s] & 0x80 else 1
            x = b[s]
            n = ((x & 0x7F) << 8) | b[s+1] if x & 0x80 else x
            s += 2 if x & 0x80 else 1
            out.append(b[s:s+n].decode('utf-8'))
        else:
            x = u16(b, s)
            n = ((x & 0x7FFF) << 16) | u16(b, s+2) if x & 0x8000 else x
            s += 4 if x & 0x8000 else 2
            out.append(b[s:s+n*2].decode('utf-16le'))
    return out

@dataclass
class Node:
    name: str
    attrs: dict = field(default_factory=dict)
    types: dict = field(default_factory=dict)
    children: list = field(default_factory=list)
    text: str = ''

def xml_tree(b):
    if u16(b, 0) != 3 or u32(b, 4) != len(b):
        raise ValueError('Not compiled Android XML')
    pool = None
    stack = []
    roots = []
    for p, t, h, n in chunks(b, u16(b, 2), len(b)):
        if t == 1:
            pool = strings(b, p)
        elif t == 0x102:
            if pool is None:
                raise ValueError('Missing XML string pool')
            ext = p + h
            name = pool[u32(b, ext + 4)]
            start, size, count = struct.unpack_from('<HHH', b, ext+8)
            node = Node(name)
            if size < 20 or ext+start+size*count > p+n:
                raise ValueError('Invalid XML attributes')
            for i in range(count):
                q = ext+start+size*i
                key = pool[u32(b, q+4)]
                raw = u32(b, q+8)
                typ, val = b[q+15], u32(b, q+16)
                if key in node.attrs:
                    raise ValueError('Duplicate XML attribute')
                node.types[key] = typ
                if typ == 3:
                    node.attrs[key] = pool[val]
                elif typ == 0x12:
                    node.attrs[key] = bool(val)
                elif typ == 1:
                    node.attrs[key] = val
                elif raw != NONE:
                    node.attrs[key] = pool[raw]
                else:
                    node.attrs[key] = val
            if stack:
                stack[-1].children.append(node)
            else:
                roots.append(node)
            stack.append(node)
        elif t == 0x103:
            name = pool[u32(b, p+h+4)]
            if not stack or stack[-1].name != name:
                raise ValueError('Unbalanced XML')
            stack.pop()
        elif t == 0x104:
            if not stack:
                raise ValueError('Unexpected XML text')
            stack[-1].text += pool[u32(b,p+h)]
    if stack or len(roots)!=1:
        raise ValueError('Unexpected XML document')
    return roots[0]

def resource_paths(b, wanted):
    if u16(b,0)!=2 or u32(b,4)!=len(b):
        raise ValueError('Invalid resources.arsc')
    global_strings = None
    paths = set()
    for p,t,h,n in chunks(b,u16(b,2),len(b)):
        if t==1:
            global_strings = strings(b,p)
        elif t==0x200 and u32(b,p+8)==wanted>>24:
            offset=u32(b,p+284) if h>=288 else 0
            for q,typ,hs,ns in chunks(b,p+h,p+n):
                if typ!=0x201 or b[q+8]+offset != (wanted>>16)&0xff:
                    continue
                flags,count,start=b[q+9],u32(b,q+12),u32(b,q+16)
                idx=wanted&0xffff
                if flags&1:
                    offsets={u16(b,q+hs+4*i):u16(b,q+hs+4*i+2)*4 for i in range(count)}
                    ofs=offsets.get(idx)
                elif flags&2:
                    raw=u16(b,q+hs+2*idx) if idx<count else 0xffff
                    ofs=None if raw==0xffff else raw*4
                else:
                    raw=u32(b,q+hs+4*idx) if idx<count else NONE
                    ofs=None if raw==NONE else raw
                if ofs is None:
                    continue
                e=q+start+ofs
                size,ef=struct.unpack_from('<HH',b,e)
                v=e+size
                if ef&9 or v+8>q+ns or b[v+3]!=3 or global_strings is None:
                    raise ValueError('Network policy resource not a simple file')
                paths.add(global_strings[u32(b,v+4)])
    if len(paths)!=1:
        raise ValueError(f'Expected one network resource file across configurations, got {paths}')
    return next(iter(paths))

def walk(node):
    yield node
    for c in node.children:
        yield from walk(c)

def network_policy(apk, app):
    if app.types.get('networkSecurityConfig')!=1:
        raise ValueError('Missing network security resource reference')
    ref=app.attrs['networkSecurityConfig']
    path=resource_paths(apk.read('resources.arsc'),ref)
    if not path.startswith('res/') or not path.endswith('.xml'):
        raise ValueError('Unexpected network security resource path')
    root=xml_tree(apk.read(path))
    assert root.name=='network-security-config' and not root.attrs
    assert [c.name for c in root.children]==['base-config','domain-config']
    base,domain=root.children
    assert base.attrs=={'cleartextTrafficPermitted':False} and not base.children
    assert domain.attrs=={'cleartextTrafficPermitted':True}
    assert len(domain.children)==1 and domain.children[0].name=='domain'
    assert domain.children[0].attrs=={'includeSubdomains':False} and domain.children[0].text.strip()=='127.0.0.1'
    assert not domain.children[0].children
    return ref,path

def verify(path,package='com.shafaq.mobile.acceptance.rc',scheme='shafaq-rc-test'):
    with zipfile.ZipFile(path) as apk:
        manifest=xml_tree(apk.read('AndroidManifest.xml'))
        assert manifest.name=='manifest' and manifest.attrs['package']==package
        apps=[x for x in manifest.children if x.name=='application']
        assert len(apps)==1
        app=apps[0]
        assert app.attrs.get('allowBackup') is False
        assert not app.attrs.get('usesCleartextTraffic',False)
        metadata={x.attrs.get('name'):x.attrs.get('value') for x in app.children if x.name=='meta-data'}
        assert metadata.get('expo.modules.updates.ENABLED') is False
        assert 'expo.modules.updates.EXPO_UPDATE_URL' not in metadata
        assert any(x.name=='data' and x.attrs.get('scheme')==scheme for x in walk(app))
        ref,respath=network_policy(apk,app)
        arch={n.split('/')[1] for n in apk.namelist() if n.startswith('lib/') and n.endswith('.so')}
        assert arch=={'arm64-v8a'}
        bundle=apk.read('assets/index.android.bundle')
        url='http://127.0.0.1:18300/api/v1'
        assert url.encode() in bundle or url.encode('utf-16le') in bundle
        return {'package':package,'scheme':scheme,'allowBackup':False,'otaEnabled':False,'networkResourceId':hex(ref),'networkResourcePath':respath,'cleartextOnly':'127.0.0.1','architecture':sorted(arch),'bundleTestApi':url,'bundleSha256':hashlib.sha256(bundle).hexdigest()}

if __name__=='__main__':
    parser=argparse.ArgumentParser()
    parser.add_argument('apk')
    args=parser.parse_args()
    print(json.dumps(verify(args.apk),indent=2))
