import assert from 'node:assert/strict';
import {inboxBackfillMatcher} from '../src/lib/inbox-backfill-identity.ts';
import {readFileSync} from 'node:fs';
import {PGlite} from '@electric-sql/pglite';
import {deduplicateInboxMessages,inboxConversationStatus,favoriteFirst} from '../src/lib/slim-inbox-usability.core.ts';
import {slimInboxMediaKind,slimProjectedActivity} from '../src/lib/slim-inbox-lazy-media.core.ts';
import {computeUnreadCountsFromActivities} from '../src/lib/inbox-read-state.ts';
const read=p=>readFileSync(new URL('../'+p,import.meta.url),'utf8');let passed=0;async function test(name,fn){await fn();passed++;console.log('PASS Inbox usability: '+name);}
const item={id:'a',type:'message_out',whatsappMessageId:'wa-1',whatsappSessionId:'session-1',text:'Same text',occurredAt:'2026-11-03T12:00:00Z'};

await test('backfill keeps distinct provider messages in the same minute and suppresses a replay',()=>{
  const matcher=inboxBackfillMatcher();
  const first={leadId:'lead',session:'s',fromMe:false,text:'1',time:'2026-12-07T07:54:14Z',providerId:'A'};
  const second={...first,time:'2026-12-07T07:54:34Z',providerId:'B'};
  matcher.remember(first);
  assert.equal(matcher.needsInsert(first,true),false);
  assert.equal(matcher.needsInsert(second,true),true);
  assert.equal(matcher.needsInsert(second,true),false);
  assert.equal(matcher.needsInsert({...second,session:'other'},false),true);
  assert.equal(matcher.needsInsert({...second,leadId:'other-lead'},false),true);
  assert.equal(matcher.needsInsert({...second,fromMe:true},true),true);
});
await test('backfill consumes each legacy row once and respects session ambiguity',()=>{
  const first={leadId:'lead',session:'s',fromMe:false,text:'1',time:'2026-12-07T07:54:14Z',providerId:'A'};
  for (const oldId of [null,'local-123']) {
    const matcher=inboxBackfillMatcher();
    matcher.remember({...first,providerId:oldId,session:null});
    assert.equal(matcher.needsInsert(first,true),false);
    assert.equal(matcher.needsInsert(first,true),false);
    assert.equal(matcher.needsInsert({...first,providerId:'B'},true),true);
    const mixed=inboxBackfillMatcher();
    mixed.remember({...first,providerId:oldId,session:null});
    assert.equal(mixed.needsInsert(first,false),true);
    assert.equal(mixed.needsInsert({...first,session:'other'},false),true);
  }
  const matcher=inboxBackfillMatcher();
  matcher.remember({...first,session:null});
  assert.equal(matcher.needsInsert(first,true),false);
});

await test('three database rows with same provider identity render once',()=>assert.equal(deduplicateInboxMessages([item,{...item,id:'b',mediaType:'conversation'},{...item,id:'c'}]).length,1));
await test('same text with different provider IDs remains two real messages',()=>assert.equal(deduplicateInboxMessages([item,{...item,id:'b',whatsappMessageId:'wa-2'}]).length,2));
await test('identical provider ID from distinct sessions stays isolated',()=>assert.equal(deduplicateInboxMessages([item,{...item,id:'b',whatsappSessionId:'session-2'}]).length,2));
await test('messages without provider IDs are never merged by text',()=>assert.equal(deduplicateInboxMessages([{...item,whatsappMessageId:null},{...item,id:'b',whatsappMessageId:null}]).length,2));
await test('deletion and reaction updates survive duplicate rendering',()=>{const rows=deduplicateInboxMessages([item,{...item,id:'b',deletedForAll:true,reactions:['👍']}]);assert(rows[0].deletedForAll);assert.deepEqual(rows[0].reactions,['👍']);});
await test('actual attachment wins over a duplicate empty message',()=>{const rows=deduplicateInboxMessages([item,{...item,id:'b',mediaType:'image',mediaUrl:'https://example.invalid/photo'}]);assert.equal(rows[0].mediaType,'image');});
for(const kind of ['conversation','extendedTextMessage','location','contact','secretEncrypted','buttons'])await test(kind+' never creates a phantom document',()=>assert.equal(slimInboxMediaKind(kind),null));
for(const [kind,mime,expected]of [['imageMessage',null,'image'],['audio','audio/ogg;codecs=opus','audio'],['sticker','image/webp','sticker'],['document','video/quicktime','video'],[null,'application/pdf','document']])await test('real '+expected+' is correctly identified',()=>assert.equal(slimInboxMediaKind(kind,mime),expected));
await test('metadata projection suppresses historical conversation attachment',()=>{const row=slimProjectedActivity({id:'a',type:'message_in',occurred_at:'2026-11-03T12:00:00Z',preview_text:'Hi',media_type:'conversation',mime_type:null,file_name:null,duration_seconds:null,whatsapp_message_id:'wa',reactions:[],deleted_for_me:false,deleted_for_all:false,error_text:null,transcription:null});assert.equal(row.mediaDeferred,false);assert.equal(row.mediaType,null);});
await test('duplicate inbound records count as one unread message',()=>{const row={lead_id:'lead',type:'message_in',occurred_at:'2026-11-03T12:00:00Z',payload:{whatsapp_message_id:'wa',whatsapp_session_id:'session'}};assert.equal(computeUnreadCountsFromActivities([row,{...row}]).get('lead'),1);});
await test('favorites sort first without mutating the automation list',()=>{const rows=[{id:'a',name:'Alpha'},{id:'b',name:'Zulu'}];assert.deepEqual(favoriteFirst(rows,new Set(['b'])).map(x=>x.id),['b','a']);assert.equal(rows[0].id,'a');});
await test('conversation status aliases retain waiting and closed states',()=>{assert.equal(inboxConversationStatus('waiting'),'aguardando');assert.equal(inboxConversationStatus('closed'),'fechada');assert.equal(inboxConversationStatus('open'),'aberta');});
await test('waiting and closed actions persist with operator/workspace authorization',()=>{const server=read('src/lib/slim-inbox-conversation.functions.ts');for(const s of ['requireSupabaseAuth','requireActiveWorkspace','assertSlimOperator',".eq('workspace_id',workspaceId)",".eq('id',data.leadId)","conversation_status:data.status"] )assert(server.includes(s),s);assert(!server.includes('sendLead'));const ui=read('src/components/inbox/InboxPage.legacy.tsx');assert(ui.includes('<SlimInboxConversationActions leadId={leadId}'));assert(!ui.includes('Marcar como resolvido'));const legacy=read('src/lib/leads.functions.legacy.ts');assert(legacy.includes('!["fechada","closed","aguardando","waiting","pending"].includes'));});
await test('generated Inbox keeps selected view, drains pages, deduplicates and exposes assistant',()=>{const code=read('src/components/inbox/InboxPage.legacy.tsx');for(const s of ['useInboxViewValue','leadConvsQuery.hasNextPage&&!leadConvsQuery.isFetching','groupConvsQuery.hasNextPage&&!groupConvsQuery.isFetching','deduplicateInboxMessages(unique.filter','<SlimInboxDraftAssistant','<SlimInboxAttachment','<SlimInboxEmojiPicker'])assert(code.includes(s),s);});
await test('star buttons never start a bot or an agent',()=>{const code=read('src/components/inbox/InboxLeadRouteEnhancements.tsx');const action=code.split('onClick={()=>automationFavorites.toggle')[1]?.split('</button>')[0];assert(action);assert(!action.includes('startBot'));assert(!action.includes('start-agent'));assert(code.includes('favoriteFirst('));});
await test('AI returns a suggestion with Brain context and never invokes sending',()=>{const code=read('src/lib/slim-inbox-draft.functions.ts');for(const s of ['buildWorkspaceAgentKnowledgeBlock','resolveWorkspaceAiKey','assertSlimOperator','generateText','abortSignal:AbortSignal.timeout','maxRetries:0'])assert(code.includes(s));for(const s of ['sendLeadMessage','executeRun','sendText'])assert(!code.includes(s));const ui=read('src/components/inbox/SlimInboxDraftAssistant.tsx');assert(ui.includes('draft!==original'));assert(ui.includes('Usar no rascunho'));});
await test('sticker picker saves separately from explicit sending',()=>{const code=read('src/components/inbox/SlimInboxStickers.tsx');assert(code.includes("kind:'sticker'"));assert(code.includes('Figurinhas'));assert(code.includes('Enviar figurinha salva'));const server=read('src/lib/leads.functions.ts');assert(server.includes('/message/sendSticker/'));assert(server.includes('sticker:mediaUrl'));});
const db=new PGlite();
await db.exec(`CREATE ROLE authenticated;CREATE ROLE anon;CREATE SCHEMA auth;CREATE SCHEMA private;
CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql AS $$SELECT current_setting('test.user',true)::uuid$$;
CREATE FUNCTION private.slim_workspace_access(w uuid) RETURNS boolean LANGUAGE sql AS $$SELECT w=current_setting('test.workspace',true)::uuid$$;
CREATE FUNCTION private.slim_session_security_allowed() RETURNS boolean LANGUAGE sql AS $$SELECT current_setting('test.session',true)='valid'$$;
CREATE TABLE auth.users(id uuid primary key);CREATE TABLE workspaces(id uuid primary key);CREATE TABLE leads(id uuid,workspace_id uuid);CREATE TABLE lead_activities(id uuid,workspace_id uuid,lead_id uuid,type text,payload jsonb,occurred_at timestamptz);
GRANT USAGE ON SCHEMA public,private,auth TO authenticated;
GRANT SELECT ON leads,lead_activities TO authenticated;`);
await db.exec(read('supabase/migrations/20261103112248_slim_inbox_personal_favorites.sql'));
const user='00000000-0000-4000-8000-000000000001',other='00000000-0000-4000-8000-000000000002',ws='00000000-0000-4000-8000-000000000003',foreign='00000000-0000-4000-8000-000000000004';
await db.query('INSERT INTO auth.users VALUES($1),($2)',[user,other]);await db.query('INSERT INTO workspaces VALUES($1),($2)',[ws,foreign]);
await db.query("SELECT set_config('test.user',$1,false),set_config('test.workspace',$2,false),set_config('test.session','valid',false)",[user,ws]);await db.exec('SET ROLE authenticated');
await test('favorite insert/read respects actor and workspace RLS',async()=>{await db.query("INSERT INTO slim_inbox_favorites(workspace_id,kind,target_id) VALUES($1,'bot','bot-a')",[ws]);assert.equal((await db.query('SELECT * FROM slim_inbox_favorites')).rows.length,1);await assert.rejects(()=>db.query("INSERT INTO slim_inbox_favorites(workspace_id,user_id,kind,target_id) VALUES($1,$2,'agent','foreign')",[ws,other]));await assert.rejects(()=>db.query("INSERT INTO slim_inbox_favorites(workspace_id,kind,target_id) VALUES($1,'bot','foreign')",[foreign]));});
await test('another actor cannot read personal favorites',async()=>{await db.query("SELECT set_config('test.user',$1,false)",[other]);assert.equal((await db.query('SELECT * FROM slim_inbox_favorites')).rows.length,0);});
await test('invalid native session cannot read or save favorites',async()=>{await db.query("SELECT set_config('test.session','invalid',false)");assert.equal((await db.query('SELECT * FROM slim_inbox_favorites')).rows.length,0);await assert.rejects(()=>db.query("INSERT INTO slim_inbox_favorites(workspace_id,kind,target_id) VALUES($1,'bot','blocked')",[ws]));});
await db.exec('RESET ROLE');await db.query("INSERT INTO leads VALUES($1,$2)",[user,ws]);await db.query("INSERT INTO lead_activities VALUES(gen_random_uuid(),$1,$2,'message_in','{\"text\":\"Earlier inbound\"}','2026-11-03T12:00:00Z'),(gen_random_uuid(),$1,$2,'message_in','{\"text\":\"Latest inbound\"}','2026-11-03T12:01:00Z'),(gen_random_uuid(),$1,$2,'message_out','{\"text\":\"Newer operator response\"}','2026-11-03T12:02:00Z')",[ws,user]);
await test('funnel preview returns latest inbound, excluding newer operator message',async()=>{const row=(await db.query('SELECT * FROM slim_latest_lead_inbound($1,$2)',[ws,[user]])).rows[0];assert.equal(row.preview,'Latest inbound');assert.equal((await db.query('SELECT * FROM slim_latest_lead_inbound($1,$2)',[foreign,[user]])).rows.length,0);});
await db.close();console.log(`${passed}/${passed} Inbox usability scenarios passed; no external messages sent.`);
