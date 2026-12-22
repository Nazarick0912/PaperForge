// @vitest-environment node

import { describe, expect, it } from "vitest";
import { tree, walk } from "../exam/tree";
import { paperMarks, questionMarks, sectionMarks } from "../store/marks";
import { outstanding } from "../store/outstanding";
import { forensicsTest, osFinal } from "./papers";

const os = osFinal.sections[0]!.questions;
const structured = forensicsTest.sections[0]!.questions;
const objective = forensicsTest.sections[1]!.questions;
const numbers = (text: string) => (text.match(/\d+/g) ?? []).map(Number);

describe("Completed examination papers", () => {
  it("has distinct, paper-scoped identifiers including all nested content", () => {
    const ids = new Set<string>();
    function visit(value: unknown, prefix: string) {
      if (!value || typeof value !== "object") return;
      if ("id" in value) {
        const id = String(value.id);
        expect(id === prefix || id.startsWith(prefix + "-"), id).toBe(true);
        expect(ids.has(id), id).toBe(false);
        ids.add(id);
      }
      for (const entry of Object.values(value)) visit(entry, prefix);
    }
    for (const paper of [osFinal, forensicsTest]) visit(paper, paper.id);
  });

  it("balances every marking scheme, including marks shared across subparts", () => {
    for (const paper of [osFinal, forensicsTest]) {
      expect(paper.sourceIds).toEqual([]);
      expect(outstanding(paper)).toEqual([]);
      expect(paperMarks(paper)).toBe(paper.targetMarks);
      for (const section of paper.sections) {
        for (const q of section.questions) {
          expect(q.citations).toEqual([]);
          let total = 0;
          for (const { node, children, shared } of walk(tree(q))) {
            if (children.length) {
              expect(node.marking).toEqual([]);
              const sum = children.flatMap((c) => c.node.marking).reduce((n, m) => n + m.marks, 0);
              expect(node.marks, node.id).toBe(node.sharedMarks ? sum : 0);
            } else {
              expect(node.marking.length).toBeGreaterThan(0);
              expect(node.marking.every((m) => m.text.trim() && m.marks > 0)).toBe(true);
              const points = node.marking.reduce((n, m) => n + m.marks, 0);
              expect(node.marks, node.id).toBe(shared ? 0 : points);
              total += points;
            }
            for (const table of node.tables ?? []) {
              expect(table.rows.length).toBeGreaterThan(0);
              for (const row of table.rows) {
                expect(row).toHaveLength(table.columns.length);
                expect(row.every((cell) => cell.trim())).toBe(true);
              }
            }
          }
          expect(questionMarks(q), q.id).toBe(total);
        }
      }
    }
    expect(os.map(questionMarks)).toEqual([25, 25, 25, 25]);
    expect(osFinal.sections.map(sectionMarks)).toEqual([100]);
    expect(forensicsTest.sections.map(sectionMarks)).toEqual([25, 15]);
    expect(structured.map((q) => q.group)).toEqual(["Part 1", "Part 2"]);
  });

  it("assigns a single reasoned answer to each objective item and balances letters", () => {
    const distribution = [0, 0, 0, 0];
    expect(objective).toHaveLength(15);
    for (const q of objective) {
      expect(q.parts).toEqual([]);
      expect(q.marks).toBe(1);
      expect(q.marking).toHaveLength(1);
      expect(q.answerLines).toBe(0);
      const { choices, correctId } = q.objective!;
      expect(choices).toHaveLength(4);
      expect(new Set(choices.map((c) => c.text.trim().toLowerCase())).size).toBe(4);
      const key = choices.findIndex((choice) => choice.id === correctId);
      expect(key).toBeGreaterThanOrEqual(0);
      distribution[key] = distribution[key]! + 1;
    }
    expect(distribution.sort()).toEqual([3, 4, 4, 4]);
    expect(objective.flatMap((q) => q.tables ?? []).map((t) => t.kind)).toEqual(["given"]);
  });
});

describe("Operating Systems solutions", () => {
  it("accounts for all free space and the largest hole", () => {
    const memory = os[0]!.parts[1]!;
    const sizes = numbers(memory.stem);
    const request = sizes.pop()!;
    const total = sizes.reduce((sum, x) => sum + x, 0);
    const largest = Math.max(...sizes);
    expect(largest).toBeLessThan(request);
    expect(total).toBeGreaterThanOrEqual(request);
    expect(memory.subparts![0]!.marking.map((m) => numbers(m.text))).toEqual([
      [total],
      [largest],
      [],
    ]);
  });

  it("grants only the rights needed for each archive duty", () => {
    const matrix = os[3]!.parts[0]!;
    expect(matrix.answerLines).toBe(0);
    const table = matrix.tables![0]!;
    expect(table.kind).toBe("answer");
    expect(table.labels).toBe(true);
    expect(table.columns).toEqual(["Role", "Register", "Catalogue", "Log"]);
    expect(table.rows).toEqual([
      ["Clerk", "W", "N", "A"],
      ["Curator", "R", "W", "A"],
      ["Auditor", "N", "R", "R"],
    ]);
  });

  it("replays each millisecond of SJF and SRTF and checks every cell and dispatch", () => {
    const scheduling = os[1]!.parts[0]!;
    const given = scheduling.tables!.find((t) => t.kind === "given")!;
    const answer = scheduling.tables!.find((t) => t.kind === "answer")!;
    function simulate(preemptive: boolean) {
      const jobs = given.rows.map(([id, arrival, burst]) => ({
        id: id!,
        arrival: Number(arrival),
        left: Number(burst),
        finish: 0,
        wait: 0,
      }));
      const lastArrival = Math.max(...jobs.map((job) => job.arrival));
      const deadline = lastArrival + jobs.reduce((sum, job) => sum + job.left, 0);
      const order: string[] = [];
      let running: (typeof jobs)[number] | undefined;
      for (let time = 0; jobs.some((job) => job.left > 0); time++) {
        if (time >= deadline) throw new Error("Scheduling did not finish");
        const ready = jobs.filter((job) => job.arrival <= time && job.left > 0);
        if (!running?.left || preemptive) {
          running = ready.sort((a, b) => a.left - b.left || a.id.localeCompare(b.id))[0];
        }
        if (!running) continue;
        if (order.at(-1) !== running.id) order.push(running.id);
        for (const job of ready) if (job !== running) job.wait++;
        if (--running.left === 0) running.finish = time + 1;
      }
      return { jobs, order };
    }
    const sjf = simulate(false);
    const srtf = simulate(true);
    expect(answer.labels).toBe(true);
    expect(answer.rows).toEqual(
      sjf.jobs.map(({ id, finish, wait }, i) => [
        id,
        String(finish),
        String(wait),
        String(srtf.jobs[i]!.finish),
        String(srtf.jobs[i]!.wait),
      ]),
    );
    for (const [i, run] of [sjf, srtf].entries()) {
      const subpart = scheduling.subparts![i]!;
      expect(subpart.marking[0]!.text).toContain(run.order.join(", "));
      expect(subpart.answerLines).toBe(0);
      expect(subpart.marking.map((m) => m.marks)).toEqual([run.jobs.length, run.jobs.length]);
    }
  });

  it("includes the first seek and reverses LOOK at the last request", () => {
    const disk = os[2]!.parts[0]!;
    const [start, ...requests] = numbers(disk.stem.split(". No further")[0]!);
    const upward = requests.filter((x) => x >= start!).sort((a, b) => a - b);
    const downward = requests.filter((x) => x < start!).sort((a, b) => b - a);
    for (const [i, order] of [requests, [...upward, ...downward]].entries()) {
      const moves = order.map((x, j) => Math.abs(x - (order[j - 1] ?? start!)));
      const points = disk.subparts![i]!.marking;
      expect(numbers(points[0]!.text)).toEqual(order);
      expect(numbers(points.at(-1)!.text)).toEqual([
        ...moves,
        moves.reduce((sum, x) => sum + x, 0),
      ]);
    }
  });

  it("reconstructs each page fault and eviction with initially empty frames", () => {
    const paging = os[2]!.parts[1]!;
    const references = numbers(paging.stem.split(".")[0]!);
    expect(paging.stem).toContain("three empty frames");
    for (const [i, policy] of ["FIFO", "LRU"].entries()) {
      const frames = new Map<number, number>();
      const faults: number[] = [];
      const victims: number[] = [];
      for (const [time, page] of references.entries()) {
        if (!frames.has(page)) {
          faults.push(time + 1);
          if (frames.size === 3) {
            const [victim] = [...frames].sort((a, b) => a[1] - b[1])[0]!;
            frames.delete(victim);
            victims.push(victim);
          }
          frames.set(page, time);
        } else if (policy === "LRU") frames.set(page, time);
      }
      const solution = paging.subparts![i]!;
      expect(solution.stem).toContain(policy);
      expect(solution.marking.slice(0, 3).map((m) => numbers(m.text))).toEqual([
        faults,
        victims,
        [faults.length],
      ]);
    }
  });
});

describe("Digital Forensics solutions", () => {
  function minutes(time: string) {
    const [hour, minute] = numbers(time);
    return hour! * 60 + minute!;
  }
  it("puts both records on the same clock before finding the interval", () => {
    const event = structured[1]!.parts[0]!;
    const [utc, local] = event.stem.match(/\d\d:\d\d/g)!;
    const offset = Number(event.stem.match(/UTC\+(\d+)/)![1]);
    const start = minutes(utc!) + offset * 60;
    const finish = minutes(local!);
    expect(minutes(event.marking[0]!.text.match(/\d\d:\d\d/g)!.at(-1)!)).toBe(start);
    expect(minutes(event.marking[1]!.text.match(/\d\d:\d\d/)![0])).toBe(finish);
    expect(finish - start).toBe(3);
    expect(event.marking[2]!.text).toContain("three minutes");
  });

  it("corrects the recorder offset in the right direction", () => {
    const q = objective[9]!;
    const [device, reference, entry] = q.stem.match(/\d\d:\d\d/g)!.map(minutes);
    const { choices, correctId } = q.objective!;
    expect(minutes(choices.find((c) => c.id === correctId)!.text)).toBe(
      entry! - (device! - reference!),
    );
  });
});
