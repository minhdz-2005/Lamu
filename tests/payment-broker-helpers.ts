import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { createServer } from "node:net";
import { setTimeout as delay } from "node:timers/promises";
import { connect, type ChannelModel, type GetMessage } from "amqplib";

const IMAGE =
  "rabbitmq:4.4.0-management-alpine@sha256:598b474e2511f37a7408f3fa580f002684638f4ad6401395102b51e3209a9a51";

export async function eventually<T>(
  probe: () => Promise<T | undefined>,
  timeout = 10000,
): Promise<T> {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    const result = await probe();
    if (result !== undefined) return result;
    await delay(50);
  }
  throw new Error("Isolated RabbitMQ assertion timed out");
}

async function freePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const address = server.address();
  if (!address || typeof address === "string")
    throw new Error("Loopback port reservation failed");
  await new Promise<void>((resolve, reject) =>
    server.close((error) => (error ? reject(error) : resolve())),
  );
  return address.port;
}

export class IsolatedPaymentBroker {
  private readonly name = `lamu-pay04-${Date.now()}-${randomBytes(5).toString("hex")}`;
  private readonly username = randomBytes(12).toString("hex");
  private readonly password = randomBytes(24).toString("hex");
  private created = false;
  private amqpPort = 0;
  private managementPort = 0;
  private connections: ChannelModel[] = [];

  // Synthetic credentials remain in memory; callers must never log this URL.
  get url(): string {
    return `amqp://${this.username}:${this.password}@127.0.0.1:${this.amqpPort}`;
  }

  private docker(args: string[], timeout = 120000): string {
    const result = spawnSync("docker", args, {
      encoding: "utf8",
      timeout,
      windowsHide: true,
    });
    // Docker failures may contain environment credentials, so never expose stderr or arguments.
    if (result.status !== 0)
      throw new Error(`Isolated RabbitMQ Docker ${args[0]} failed`);
    return result.stdout.trim();
  }

  async start(): Promise<void> {
    this.amqpPort = await freePort();
    this.managementPort = await freePort();
    this.docker([
      "create",
      "--name",
      this.name,
      "-e",
      `RABBITMQ_DEFAULT_USER=${this.username}`,
      "-e",
      `RABBITMQ_DEFAULT_PASS=${this.password}`,
      "-p",
      `127.0.0.1:${this.amqpPort}:5672`,
      "-p",
      `127.0.0.1:${this.managementPort}:15672`,
      IMAGE,
    ]);
    this.created = true;
    this.docker(["start", this.name]);
    await this.ready();
  }

  async connection(): Promise<ChannelModel> {
    const connection = await connect(
      {
        hostname: "127.0.0.1",
        port: this.amqpPort,
        username: this.username,
        password: this.password,
        heartbeat: 5,
      },
      { timeout: 2000 },
    );
    // Expected socket loss during the persistence restart must not crash Jest.
    connection.on("error", () => undefined);
    this.connections = [...this.connections, connection];
    return connection;
  }

  private async ready(): Promise<void> {
    await eventually(async () => {
      try {
        const connection = await this.connection();
        await connection.close();
        await this.management("/api/overview");
        return true;
      } catch {
        return undefined;
      }
    }, 90000);
  }

  async management(path: string): Promise<unknown> {
    const response = await fetch(
      `http://127.0.0.1:${this.managementPort}${path}`,
      {
        headers: {
          authorization: `Basic ${Buffer.from(`${this.username}:${this.password}`).toString("base64")}`,
        },
        signal: AbortSignal.timeout(2000),
      },
    );
    if (!response.ok)
      throw new Error("Isolated RabbitMQ management request failed");
    return response.json();
  }

  async restart(): Promise<void> {
    await this.closeConnections();
    this.docker(["restart", "--time", "10", this.name]);
    await this.ready();
  }

  // TC-PAY-37: a longer outage than restart(); the container and its
  // durable queues stay, resume() waits until AMQP and management answer.
  async stop(): Promise<void> {
    await this.closeConnections();
    this.docker(["stop", "--time", "10", this.name]);
  }

  async resume(): Promise<void> {
    this.docker(["start", this.name]);
    await this.ready();
  }

  private async closeConnections(): Promise<void> {
    const connections = this.connections;
    this.connections = [];
    // Connections explicitly closed by tests or by broker shutdown are already reclaimed.
    await Promise.allSettled(
      connections.map((connection) => connection.close()),
    );
  }

  async dispose(): Promise<void> {
    await this.closeConnections();
    if (this.created) {
      this.docker(["rm", "--force", "--volumes", this.name]);
      this.created = false;
    }
  }
}

export function getEventually(
  channel: { get(queue: string): Promise<GetMessage | false> },
  queue: string,
  timeout?: number,
): Promise<GetMessage> {
  return eventually(
    async () => (await channel.get(queue)) || undefined,
    timeout,
  );
}
