const assert = require('node:assert/strict');
const {randomUUID}=require('node:crypto');
const live=process.argv.includes('--live-direct');
if(!live){
  process.env.ANTHROPIC_API_KEY='fixture';
  global.fetch=async(url,init)=>{
    assert.equal(url,'https://api.anthropic.com/v1/messages');
    const body=JSON.parse(init.body);
    assert.equal(body.tool_choice.type,'auto');
    assert.equal(body.max_tokens,256);
    assert.match(body.system,/answer/);
    return Response.json({model:body.model,usage:{input_tokens:1,output_tokens:1},stop_reason:'tool_use',
      content:[{type:'tool_use',name:'answer',id:'fixture',input:{sum:4}}]});
  };
}
(async()=>{
for(const [agent,folder] of [['home','platform'],['pm','platform'],['otto','swarm']]){
  process.env['RUPERT_'+agent.toUpperCase()+'_MODEL']='direct';
  const {lensCall}=require('../agents/'+agent+'/functions/lib/'+folder+'/lens-call');
  const r=await lensCall(agent+'.fixture-v1',{model:'claude-sonnet-5-6',runMode:'eval',
    intent:'test',correlationId:randomUUID(),maxTokens:256,system:'Return the sum.',
    messages:[{role:'user',content:'2+2?'}],toolChoice:{type:'tool',name:'answer'},
    tools:[{name:'answer',input_schema:{type:'object',properties:{sum:{type:'integer'}},required:['sum']}}]});
  assert.equal(r.content.find(b=>b.name==='answer')?.input.sum,4);
  assert.equal(r.eventId,undefined);
  console.log(agent,'direct ok');
}
})().catch(e=>{console.error(e.message);process.exitCode=1});
