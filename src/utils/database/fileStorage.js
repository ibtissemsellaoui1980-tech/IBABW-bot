import fs from 'node:fs/promises';
import path from 'node:path';

export class FileStorage {
    constructor(filePath = path.resolve(process.env.DATA_FILE || path.join(process.env.DATA_DIR || 'data', 'bot-data.json'))) {
        this.filePath = path.resolve(filePath);
        this.data = new Map();
        this.expirationTimes = new Map();
        this.writeQueue = Promise.resolve();
    }

    async initialize() {
        await fs.mkdir(path.dirname(this.filePath), { recursive: true });
        try {
            const raw = await fs.readFile(this.filePath, 'utf8');
            const saved = JSON.parse(raw);
            if (!saved || typeof saved !== 'object' || Array.isArray(saved)) {
                throw new Error('Persistent data file has an invalid root structure.');
            }
            this.data = new Map(Object.entries(saved.data || {}));
            this.expirationTimes = new Map(
                Object.entries(saved.expirationTimes || {}).map(([key, value]) => [key, Number(value)])
            );
            await this.removeExpired();
        } catch (error) {
            if (error.code !== 'ENOENT') throw error;
            await this.persist();
        }
        return this;
    }

    async persist() {
        const snapshot = JSON.stringify({
            version: 1,
            data: Object.fromEntries(this.data),
            expirationTimes: Object.fromEntries(this.expirationTimes),
        });
        const task = this.writeQueue.catch(() => {}).then(async () => {
            const tempPath = `${this.filePath}.${process.pid}.tmp`;
            await fs.writeFile(tempPath, snapshot, 'utf8');
            await fs.rename(tempPath, this.filePath);
        });
        this.writeQueue = task;
        await task;
    }

    async removeExpired() {
        const now = Date.now();
        let changed = false;
        for (const [key, expiresAt] of this.expirationTimes) {
            if (now > expiresAt) {
                this.data.delete(key);
                this.expirationTimes.delete(key);
                changed = true;
            }
        }
        if (changed) await this.persist();
    }

    async get(key, defaultValue = null) {
        const expiresAt = this.expirationTimes.get(key);
        if (expiresAt && Date.now() > expiresAt) {
            this.data.delete(key);
            this.expirationTimes.delete(key);
            await this.persist();
            return defaultValue;
        }
        return this.data.has(key) ? this.data.get(key) : defaultValue;
    }

    async set(key, value, ttl = null) {
        this.data.set(key, value);
        if (ttl && ttl > 0) this.expirationTimes.set(key, Date.now() + ttl * 1000);
        else this.expirationTimes.delete(key);
        await this.persist();
        return true;
    }

    async delete(key) {
        this.data.delete(key);
        this.expirationTimes.delete(key);
        await this.persist();
        return true;
    }

    async list(prefix = '') {
        await this.removeExpired();
        return [...this.data.keys()].filter(key => key.startsWith(prefix));
    }

    async exists(key) {
        return (await this.get(key, undefined)) !== undefined;
    }

    async increment(key, amount = 1) {
        const value = Number(await this.get(key, 0)) + amount;
        await this.set(key, value);
        return value;
    }

    async decrement(key, amount = 1) {
        const value = Number(await this.get(key, 0)) - amount;
        await this.set(key, value);
        return value;
    }

    async clear() {
        this.data.clear();
        this.expirationTimes.clear();
        await this.persist();
        return true;
    }
}
