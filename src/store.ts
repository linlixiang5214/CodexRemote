import { DatabaseSync } from 'node:sqlite'
import { basename, resolve, sep, dirname } from 'node:path'
import { realpathSync, statSync } from 'node:fs'
import { homedir } from 'node:os'

export type Entry = {
  id: number
  task: number
  role: 'user' | 'answer' | 'notice'
  source: string
  body: string
  ts: number
}
export type Task = { id: number; project: string; thread: string; state: string; info: string; updated: number }
export type Topic = { task: number; root: string; tid: string; link: string }
export type Owner = { user: string; chat: string; tenant: string }
export class Store {
  db: DatabaseSync
  constructor(file: string) {
    this.db = new DatabaseSync(file)
    this.db.exec(`
      PRAGMA busy_timeout=3000;
      CREATE TABLE IF NOT EXISTS timeline(id INTEGER PRIMARY KEY,task INTEGER NOT NULL,role TEXT NOT NULL,source TEXT NOT NULL,body TEXT NOT NULL,ts INTEGER NOT NULL);
      CREATE INDEX IF NOT EXISTS timeline_task ON timeline(task,id);
      CREATE TABLE IF NOT EXISTS meta (k TEXT PRIMARY KEY,v TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS messages (mid TEXT PRIMARY KEY,task INTEGER,ts INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS tasks (id INTEGER PRIMARY KEY AUTOINCREMENT,project TEXT NOT NULL,
        thread TEXT UNIQUE NOT NULL,state TEXT NOT NULL,info TEXT NOT NULL,updated INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS topics(task INTEGER PRIMARY KEY, root TEXT NOT NULL UNIQUE, tid TEXT NOT NULL, link TEXT NOT NULL);
      CREATE UNIQUE INDEX IF NOT EXISTS unique_topic ON topics(tid) WHERE tid<>'';
      UPDATE tasks SET state='中断' WHERE state IN ('运行中','压缩中','停止中');
      DELETE FROM messages WHERE ts < unixepoch()*1000-2592000000;
    `)
  }
  get(k: string) {
    return this.db.prepare('SELECT v FROM meta WHERE k=?').get(k)?.v as string | undefined
  }
  put(k: string, v: string) {
    this.db.prepare('INSERT OR REPLACE INTO meta VALUES(?,?)').run(k, v)
  }
  owner(): Owner | undefined {
    const s = this.get('owner')
    return s ? JSON.parse(s) : undefined
  }
  claim(mid: string) {
    return this.db.prepare('INSERT OR IGNORE INTO messages VALUES(?,NULL,?)').run(mid, Date.now()).changes === 1
  }
  link(mid: string, id: number) {
    this.db.prepare('INSERT OR REPLACE INTO messages VALUES(?,?,?)').run(mid, id, Date.now())
  }
  ref(mid?: string) {
    return mid ? Number(this.db.prepare('SELECT task FROM messages WHERE mid=?').get(mid)?.task) || 0 : 0
  }
  topic(id: number) {
    return this.db.prepare('SELECT * FROM topics WHERE task=?').get(id) as Topic | undefined
  }
  byRoot(root?: string) {
    return root
      ? (this.db.prepare('SELECT * FROM topics WHERE root=?').get(root) as Topic | undefined)
      : undefined
  }
  byThread(tid?: string) {
    return tid ? (this.db.prepare('SELECT * FROM topics WHERE tid=?').get(tid) as Topic | undefined) : undefined
  }
  saveTopic(topic: Topic) {
    const { task, root, tid, link } = topic
    if (!root || !task) throw Error('Invalid topic')
    const change = this.db
      .prepare(
        `INSERT INTO topics VALUES(?,?,?,?) ON CONFLICT(task) DO UPDATE SET
      tid=excluded.tid,link=excluded.link WHERE topics.root=excluded.root AND (topics.tid='' OR topics.tid=excluded.tid)`
      )
      .run(task, root, tid, link)
    if (!change.changes) throw Error('Topic already bound')
  }
  sessions(project: string) {
    return this.db
      .prepare('SELECT * FROM tasks WHERE project=? ORDER BY updated DESC,id DESC')
      .all(project) as Task[]
  }
  add(project: string, thread: string) {
    const id = Number(
      this.db
        .prepare("INSERT INTO tasks(project,thread,state,info,updated) VALUES(?,?,'就绪','',?)")
        .run(project, thread, Date.now()).lastInsertRowid
    )
    this.select(id)
    return this.task(id)!
  }
  replaceEmpty(t: Task, thread: string) {
    const change = this.db
      .prepare("UPDATE tasks SET thread=? WHERE id=? AND thread=? AND state='就绪' AND info='' AND updated=?")
      .run(thread, t.id, t.thread, t.updated)
    if (change.changes !== 1) throw Error('会话状态已变化')
    t.thread = thread
  }
  select(id: number) {
    const t = this.task(id)
    if (t) this.put('project-current:' + t.project, String(id))
    this.put('current', String(id))
  }
  lastForProject(project: string) {
    const t = this.task(Number(this.get('project-current:' + project)) || 0)
    if (t?.project === project) return t
    return this.db
      .prepare('SELECT * FROM tasks WHERE project=? ORDER BY updated DESC,id DESC LIMIT 1')
      .get(project) as Task | undefined
  }
  findThread(thread: string) {
    return this.db.prepare('SELECT * FROM tasks WHERE thread=?').get(thread) as Task | undefined
  }
  task(id: number) {
    return this.db.prepare('SELECT * FROM tasks WHERE id=?').get(id) as Task | undefined
  }
  current() {
    return Number(this.get('current')) || 0
  }
  update(t: Task, state: string, info = t.info) {
    Object.assign(t, { state, info, updated: Date.now() })
    this.db.prepare('UPDATE tasks SET state=?,info=?,updated=? WHERE id=?').run(state, info, t.updated, t.id)
  }
  entry(task: number, role: Entry['role'], source: string, body: string) {
    this.db
      .prepare('INSERT INTO timeline(task,role,source,body,ts) VALUES(?,?,?,?,?)')
      .run(task, role, source, body.slice(0, 32000), Date.now())
  }
  history(id: number, limit = 60) {
    return (
      this.db.prepare('SELECT * FROM timeline WHERE task=? ORDER BY id DESC LIMIT ?').all(id, limit) as Entry[]
    ).reverse()
  }
  latest(id: number) {
    return String(
      this.db
        .prepare("SELECT body FROM timeline WHERE task=? AND role='answer' ORDER BY id DESC LIMIT 1")
        .get(id)?.body || ''
    )
  }
  list() {
    return this.db.prepare('SELECT * FROM tasks ORDER BY updated DESC LIMIT 15').all() as Task[]
  }
  close() {
    this.db.close()
  }
}
export function checkProject(p: string, root: string, allowHome = false) {
  const path = realpathSync(p),
    home = realpathSync(homedir())
  if (allowHome && p === home && path === home) return home
  if (
    path !== resolve(p) ||
    !statSync(path).isDirectory() ||
    path === home ||
    dirname(path) === path ||
    [root, home + '/.codex', home + '/.ssh', home + '/Library', home + '/.config', home + '/Applications'].some(
      (d) => overlap(d, path)
    )
  )
    throw Error('不可用的项目目录')
  return path
}
export const overlap = (a: string, b: string) => a === b || a.startsWith(b + sep) || b.startsWith(a + sep)
export const projectName = (p: string) =>
  basename(p)
    .replace(/[\r\n]/g, ' ')
    .slice(0, 80)
