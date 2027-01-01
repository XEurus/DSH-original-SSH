import { test } from 'node:test'
import assert from 'node:assert/strict'
import { parsePrompt } from '../src/ssh-backend/askpass.ts'

test('recognize both OpenSSH fingerprint formats and reject incomplete confirmations',()=>{
  const fingerprint='SHA256:'+'a'.repeat(43)
  const prompt=line=>"The authenticity of host '[127.0.0.1]:2222 ([127.0.0.1]:2222)' can't be established.\r\n"+line+
    '\r\nAre you sure you want to continue connecting (yes/no/[fingerprint])? '
  for (const line of ['RSA key fingerprint is '+fingerprint+'.','RSA key fingerprint is: '+fingerprint]) {
    assert.deepEqual(parsePrompt(prompt(line),'confirm','test'), {kind:'host-key',host:'[127.0.0.1]:2222',keyType:'RSA',fingerprint})
  }
  for (const bad of ['RSA key fingerprint is: '+fingerprint.slice(0,-1),'RSA key fingerprint is: '+fingerprint+'x','']) {
    assert.equal(parsePrompt(prompt(bad),'confirm','test'),undefined)
  }
})
