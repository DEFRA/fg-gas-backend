import {
  DeleteMessageCommand,
  ReceiveMessageCommand,
  SQSClient,
} from "@aws-sdk/client-sqs";
import { setTimeout } from "node:timers/promises";
import { config } from "./config.js";
import { logger } from "./logger.js";
import { withTraceParent } from "./trace-parent.js";
import { randomBytes } from "node:crypto";

// W3C traceparent: version 00, 32-hex trace id, 16-hex span id, sampled.
const newTraceParent = () =>
  `00-${randomBytes(16).toString("hex")}-${randomBytes(8).toString("hex")}-01`;

// Events from ConfigBroker do not carry a traceparent so we create one here. Allowing correlation
// downstream and preventing undefined values. Downside is that these values can not be traced back to CB.
export const getOrCreateTraceParent = (body) =>
  body?.traceparent || newTraceParent();

export class SqsSubscriber {
  constructor(options) {
    this.queueUrl = options.queueUrl;
    this.onMessage = options.onMessage;
    this.isRunning = false;

    this.sqsClient = new SQSClient({
      region: config.region,
      endpoint: config.awsEndpointUrl,
    });
  }

  // Polling runs until stop(), so it is not awaited. poll() handles its own
  // errors; this only catches a failure that escapes the loop.
  start() {
    this.isRunning = true;
    this.poll().catch((err) => {
      logger.error({ err }, `Stopped polling SQS queue ${this.queueUrl}`);
    });
  }

  stop() {
    this.isRunning = false;
  }

  async poll() {
    logger.info(`Started polling SQS queue: ${this.queueUrl}`);

    while (this.isRunning) {
      try {
        const messages = await this.getMessages();
        await Promise.all(messages.map((m) => this.processMessage(m)));
      } catch (err) {
        logger.error({ err }, `Error polling SQS queue ${this.queueUrl}`);
        await setTimeout(30000);
      }
    }

    logger.info(`Stopped polling SQS queue: ${this.queueUrl}`);
  }

  async processMessage(message) {
    let body;

    try {
      body = JSON.parse(message.Body);
    } catch (err) {
      logger.error(
        { err },
        `Error parsing SQS message body for message ${message.MessageId}`,
      );
      return;
    }

    const messageMetaData = {
      messageId: message.MessageId,
      sentTimeStamp: message.Attributes?.SentTimestamp,
    };

    // Everything logged inside carries the message's trace id.
    await withTraceParent(getOrCreateTraceParent(body), async () => {
      logger.info(`Processing SQS message ${message.MessageId}`);

      try {
        await this.onMessage(body, message.MessageAttributes, messageMetaData);
        await this.deleteMessage(message);
      } catch (err) {
        logger.error(
          { err },
          `Error processing SQS message ${message.MessageId}`,
        );
      }
    });
  }

  async getMessages() {
    const response = await this.sqsClient.send(
      new ReceiveMessageCommand({
        QueueUrl: this.queueUrl,
        MaxNumberOfMessages: 10,
        WaitTimeSeconds: 20,
        AttributeNames: ["All"],
        MessageAttributeNames: ["All"],
      }),
    );

    return response.Messages || [];
  }

  async deleteMessage(message) {
    await this.sqsClient.send(
      new DeleteMessageCommand({
        QueueUrl: this.queueUrl,
        ReceiptHandle: message.ReceiptHandle,
      }),
    );
  }
}
