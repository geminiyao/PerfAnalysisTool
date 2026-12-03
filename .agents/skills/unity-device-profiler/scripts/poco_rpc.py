"""AOE Poco ExecuteLua transport. Calls are never retried automatically."""
import argparse,json,socket,struct


def execute(lua,port=5001,timeout=30,request_id=1):
    if not isinstance(lua,str) or not lua.strip():raise ValueError('Lua code is required')
    body=json.dumps(dict(jsonrpc='2.0',method='ExecuteLua',params=[lua],id=request_id),ensure_ascii=False).encode('utf-8')
    def read_exact(sock,size):
        chunks=[]
        while size:
            part=sock.recv(size)
            if not part:raise ConnectionError('Poco closed the connection before the response completed')
            chunks.append(part);size-=len(part)
        return b''.join(chunks)
    with socket.create_connection(('127.0.0.1',port),timeout=timeout) as sock:
        sock.settimeout(timeout)
        sock.sendall(struct.pack('<I',len(body))+body)
        size=struct.unpack('<I',read_exact(sock,4))[0]
        if not 0<size<=100_000_000:raise ValueError(f'Invalid response size: {size}')
        response=json.loads(read_exact(sock,size))
    if response.get('id') not in (None,request_id):raise ValueError('Poco response id does not match request')
    if response.get('error') is not None:raise RuntimeError(f"ExecuteLua: {response['error']}")
    result=response.get('result')
    return result[0] if isinstance(result,list) and result else result


def main():
    p=argparse.ArgumentParser(description=__doc__);g=p.add_mutually_exclusive_group(required=True)
    g.add_argument('--file');g.add_argument('--lua');p.add_argument('--port',type=int,default=5001);p.add_argument('--timeout',type=float,default=30)
    a=p.parse_args()
    if a.file:
        with open(a.file,encoding='utf-8-sig') as f:lua=f.read()
    else:lua=a.lua
    value=execute(lua,a.port,a.timeout)
    print(value if isinstance(value,str) else json.dumps(value,ensure_ascii=False))


if __name__=='__main__':main()
