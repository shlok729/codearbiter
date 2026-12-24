// M5 experiment, part 4: compile time of C++ programs with many headers.
// Usage: JUDGE_CPUSET=0-11 node experiments/m5-gvisor/cpp-compile.mjs
import { Buffer } from 'node:buffer';
import console from 'node:console';
import { randomUUID } from 'node:crypto';
import { compileProgram, loadConfig, withJob } from '../../packages/runner/src/index.ts';
const src = {
 bits: '#include <bits/stdc++.h>\nusing namespace std;\nint main(){long long a,b; cin>>a>>b; cout<<a+b<<"\\n";}',
 heavy: '#include <bits/stdc++.h>\nusing namespace std;\nint main(){map<string,vector<int>> m; string s; while(cin>>s) m[s].push_back(1); vector<pair<string,int>> v; for(auto&[k,x]:m) v.push_back({k,(int)x.size()}); sort(v.begin(),v.end()); regex r("a+"); for(auto&p:v) if(regex_search(p.first,r)) cout<<p.first; unordered_map<int,set<int>> u; u[1].insert(2); priority_queue<int> q; q.push(1); cout<<q.top()<<u.size();}' };
for (const runtime of ['runc','runsc']) for (const [n,s] of Object.entries(src)) for (let i=0;i<2;i++)
 await withJob({judgeRunId:randomUUID(),leaseToken:'0',language:'CPP20'},{...loadConfig(),runtime},undefined,async j=>{const r=await compileProgram(j,Buffer.from(s)); console.log(runtime,n,r.ok, r.ok?`cpu ${r.report.cpuTimeUs/1e3} wall ${Math.round(r.report.wallTimeUs/1e3)} peak ${Math.round(r.report.memoryPeakBytes/2**20)}`:r.reason+' '+r.diagnostics.slice(0,200));});
