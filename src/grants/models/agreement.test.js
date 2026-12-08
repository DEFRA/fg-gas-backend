import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Agreement, AgreementStatus } from "./agreement.js";

describe("Agreement", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2021, 1, 1, 13));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("creates a new Agreement", () => {
    const agreement = Agreement.new({
      agreementRef: "AG123",
      date: "2024-01-01T00:00:00Z",
    });

    expect(agreement.agreementRef).toBe("AG123");
    expect(agreement.latestStatus).toBe(AgreementStatus.Offered);
    expect(agreement.history).toHaveLength(1);
    expect(agreement.history[0].agreementStatus).toBe(AgreementStatus.Offered);
    expect(agreement.history[0].createdAt).toBe("2024-01-01T00:00:00Z");
    expect(agreement.updatedAt).toEqual("2021-02-01T13:00:00.000Z");
  });

  it("creates a draft Agreement when Agreements says it is a draft", () => {
    const agreement = Agreement.new({
      agreementRef: "AG123",
      date: "2024-01-01T00:00:00Z",
      status: "draft",
    });

    expect(agreement.latestStatus).toBe(AgreementStatus.Draft);
    expect(agreement.history[0].agreementStatus).toBe(AgreementStatus.Draft);
  });

  it("creates an offered Agreement for any other status", () => {
    const agreement = Agreement.new({
      agreementRef: "AG123",
      date: "2024-01-01T00:00:00Z",
      status: "offered",
    });

    expect(agreement.latestStatus).toBe(AgreementStatus.Offered);
  });

  it("offers a draft Agreement", () => {
    const agreement = Agreement.new({
      agreementRef: "AG123",
      date: "2024-01-01T00:00:00Z",
      status: "draft",
    });

    agreement.offer("2024-03-01T00:00:00Z");

    expect(agreement.latestStatus).toBe(AgreementStatus.Offered);
    expect(agreement.history).toHaveLength(2);
    expect(agreement.history[1].agreementStatus).toBe(AgreementStatus.Offered);
    expect(agreement.history[1].createdAt).toBe("2024-03-01T00:00:00Z");
    expect(agreement.updatedAt).toEqual("2021-02-01T13:00:00.000Z");
  });

  it.each(["offered", "accepted", "withdrawn"])(
    "offers only a draft, never one that is %s",
    (status) => {
      const agreement = Agreement.new({
        agreementRef: "AG123",
        date: "2024-01-01T00:00:00Z",
        status,
      });

      expect(() => agreement.offer("2024-03-01T00:00:00Z")).toThrow(
        expect.objectContaining({
          output: expect.objectContaining({ statusCode: 409 }),
          message: expect.stringContaining("so it cannot be offered"),
        }),
      );
      expect(agreement.history).toHaveLength(1);
    },
  );

  it("accepts an offered Agreement", () => {
    const agreement = Agreement.new({
      agreementRef: "AG123",
      date: "2024-01-01T00:00:00Z",
    });

    agreement.accept({
      startDate: "2024-02-01T00:00:00Z",
      endDate: "2024-02-01T00:00:00Z",
      acceptedDate: "2024-02-01T00:00:00Z",
    });

    expect(agreement.latestStatus).toBe(AgreementStatus.Accepted);
    expect(agreement.history).toHaveLength(2);
    expect(agreement.history[1].agreementStatus).toBe(AgreementStatus.Accepted);
    expect(agreement.history[1].createdAt).toEqual("2021-02-01T13:00:00.000Z");
    expect(agreement.updatedAt).toEqual("2021-02-01T13:00:00.000Z");
  });

  it("withdraws an offered Agreement", () => {
    const agreement = Agreement.new({
      agreementRef: "AG123",
      date: "2024-01-01T00:00:00Z",
    });

    agreement.withdraw("2024-03-01T00:00:00Z");

    expect(agreement.latestStatus).toBe(AgreementStatus.Withdrawn);
    expect(agreement.history).toHaveLength(2);
    expect(agreement.history[1].agreementStatus).toBe(
      AgreementStatus.Withdrawn,
    );
    expect(agreement.history[1].createdAt).toBe("2024-03-01T00:00:00Z");
    expect(agreement.updatedAt).toEqual("2021-02-01T13:00:00.000Z");
  });

  it("cancels an offered Agreement", () => {
    const agreement = Agreement.new({
      agreementRef: "AG123",
      date: "2024-01-01T00:00:00Z",
    });

    agreement.cancel("2024-03-01T00:00:00Z");

    expect(agreement.latestStatus).toBe(AgreementStatus.Cancelled);
    expect(agreement.history).toHaveLength(2);
    expect(agreement.history[1].agreementStatus).toBe(
      AgreementStatus.Cancelled,
    );
    expect(agreement.history[1].createdAt).toBe("2024-03-01T00:00:00Z");
    expect(agreement.updatedAt).toEqual("2021-02-01T13:00:00.000Z");
  });

  it("terminates an accepted Agreement", () => {
    const agreement = Agreement.new({
      agreementRef: "AG123",
      date: "2024-01-01T00:00:00Z",
    });

    agreement.accept({
      startDate: "2024-02-01T00:00:00Z",
      endDate: "2025-02-01T00:00:00Z",
      acceptedDate: "2024-02-01T00:00:00Z",
    });

    agreement.terminate("2024-06-01T00:00:00Z");

    expect(agreement.latestStatus).toBe(AgreementStatus.Terminated);
    expect(agreement.history).toHaveLength(3);
    expect(agreement.history[2].agreementStatus).toBe(
      AgreementStatus.Terminated,
    );
    expect(agreement.history[2].createdAt).toBe("2024-06-01T00:00:00Z");
    expect(agreement.updatedAt).toEqual("2021-02-01T13:00:00.000Z");
  });
});
