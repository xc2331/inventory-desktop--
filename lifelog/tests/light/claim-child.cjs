'use strict'
const Database = require('better-sqlite3')
const { AnalysisQueue } = require('../../background/analysis-queue')
const db = new Database(process.argv[2])
db.pragma('busy_timeout = 5000')
const queue = new AnalysisQueue({getDb:()=>db,now:()=>10000,leaseMs:5000})
const job = queue.claim(10000)
console.log(JSON.stringify({claimed:!!job,id:job?.id || null}))
db.close()
