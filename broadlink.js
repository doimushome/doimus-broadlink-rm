"use strict";
const dgram = require("dgram");
const crypto = require("crypto");

const DEFAULT_KEY = Buffer.from([
  0x09, 0x76, 0x28, 0x34, 0x3f, 0xe9, 0x9e, 0x23,
  0x76, 0x5c, 0x15, 0x51, 0xcd, 0x93, 0x3e, 0xcd,
]);

const DEFAULT_IV = Buffer.from([
  0x56, 0x2e, 0x17, 0x99, 0x6d, 0x09, 0x3d, 0x28,
  0xdd, 0xb3, 0xba, 0x69, 0x5a, 0x2e, 0x6f, 0x58,
]);

const PORT = 80;

class BroadlinkRM {
  constructor(opts = {}) {
    this.host = opts.host;
    this.log = opts.log || function () {};
    this.count = 1;
    this.key = DEFAULT_KEY;
    this.iv = DEFAULT_IV;
    this.id = Buffer.alloc(4, 0);
    this.mac = null;

    if (opts.mac) {
      const clean = opts.mac.replace(/[^a-fA-F0-9]/g, "");
      this.mac = Buffer.from(clean, "hex");
    }
  }

  _encrypt(data) {
    const c = crypto.createCipheriv("aes-128-cbc", this.key, this.iv);
    return Buffer.concat([c.update(data), c.final()]);
  }

  _decrypt(data) {
    const d = crypto.createDecipheriv("aes-128-cbc", this.key, this.iv);
    return Buffer.concat([d.update(data), d.final()]);
  }

  _buildPacket(command, payload) {
    const plaintext = Buffer.alloc(payload.length + 4, 0);
    payload.copy(plaintext, 4);
    const encrypted = this._encrypt(plaintext);

    const header = Buffer.alloc(0x38, 0);
    header[0] = 0xbe;
    header[1] = 0xba;
    header[2] = 0xfe;
    header[3] = 0xca;
    header.writeUInt16LE(0x38 + encrypted.length - 4, 4);
    header[8] = command;
    header.writeUInt32LE(this.count++, 0x0a);

    if (this.mac) this.mac.copy(header, 0x12);
    this.id.copy(header, 0x18);

    return Buffer.concat([header, encrypted]);
  }

  _send(packet, timeout) {
    return new Promise((resolve, reject) => {
      const socket = dgram.createSocket("udp4");
      let done = false;

      const settle = (fn) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        socket.close();
        fn();
      };

      const timer = setTimeout(
        () => settle(() => reject(new Error("Response timeout"))),
        timeout,
      );

      socket.on("message", (msg) => {
        if (done) return;
        if (msg.length < 0x38) return;
        if (msg.readUInt32BE(0) !== 0xbebafeca) return;
        settle(() => resolve(msg));
      });

      socket.on("error", (err) => settle(() => reject(err)));

      socket.bind(0, () => {
        socket.send(packet, 0, packet.length, PORT, this.host, (err) => {
          if (err) settle(() => reject(err));
        });
      });
    });
  }

  async authenticate() {
    const response = await this._send(
      this._buildPacket(0x65, Buffer.alloc(80, 0)),
      5000,
    );

    const errCode = response.readUInt16LE(0x22);
    if (errCode !== 0) {
      throw new Error("Authentication failed (error " + errCode + ")");
    }

    const encPayload = response.slice(0x38);
    if (encPayload.length < 16) {
      throw new Error("Auth response too short");
    }

    const decrypted = this._decrypt(encPayload);

    this.id = decrypted.slice(8, 12);
    const newKey = decrypted.slice(12, 28);
    if (newKey.length === 16 && !newKey.equals(Buffer.alloc(16, 0))) {
      this.key = newKey;
    }

    if (!this.mac) {
      this.mac = response.slice(0x12, 0x18);
    }

    this.log("debug", "Broadlink RM authenticated at " + this.host);
  }

  async sendIR(hexCode) {
    if (!hexCode || typeof hexCode !== "string" || hexCode.length % 2 !== 0) {
      throw new Error("Invalid IR code format");
    }

    const irData = Buffer.from(hexCode, "hex");
    const response = await this._send(
      this._buildPacket(0x6a, irData),
      10000,
    );

    const errCode = response.readUInt16LE(0x22);
    if (errCode !== 0) {
      throw new Error("Send IR failed (error " + errCode + ")");
    }
  }

}

module.exports = { BroadlinkRM };
