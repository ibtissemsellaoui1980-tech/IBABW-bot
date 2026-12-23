const dns = require("node:dns").promises;
const net = require("node:net");
const tls = require("node:tls");

const nodes = [
    { name: "TriniumHost", host: "lavalink.triniumhost.com", ports: [4333, 443, 6000] },
    { name: "Jirayu", host: "lavalink.jirayu.net", ports: [13592, 443] }
];

function tcpTest(host, port) {
    return new Promise(resolve => {
        const socket = net.createConnection({ host, port });
        const timer = setTimeout(() => {
            socket.destroy();
            resolve("TIMEOUT");
        }, 6000);

        socket.once("connect", () => {
            clearTimeout(timer);
            socket.destroy();
            resolve("CONNECTED");
        });

        socket.once("error", error => {
            clearTimeout(timer);
            resolve(error.code || error.message);
        });
    });
}

function tlsTest(host, port) {
    return new Promise(resolve => {
        const socket = tls.connect({
            host,
            port,
            servername: host,
            rejectUnauthorized: true
        });

        const timer = setTimeout(() => {
            socket.destroy();
            resolve("TLS TIMEOUT");
        }, 6000);

        socket.once("secureConnect", () => {
            clearTimeout(timer);
            resolve(`TLS OK (${socket.getProtocol()})`);
            socket.destroy();
        });

        socket.once("error", error => {
            clearTimeout(timer);
            resolve(`TLS ERROR: ${error.code || error.message}`);
        });
    });
}

async function run() {
    for (const node of nodes) {
        console.log(`\n=== ${node.name} ===`);

        try {
            const addresses = await dns.lookup(node.host, { all: true });
            console.log("DNS:", addresses.map(a => a.address).join(", "));
        } catch (error) {
            console.log("DNS ERROR:", error.code || error.message);
            continue;
        }

        for (const port of node.ports) {
            console.log(`\nPort ${port}`);
            console.log("TCP:", await tcpTest(node.host, port));

            if (port === 443) {
                console.log("TLS:", await tlsTest(node.host, port));
            }
        }
    }
}

run().catch(console.error);
