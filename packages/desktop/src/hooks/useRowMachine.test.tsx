import { act, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import type { Feature } from "@/api/generated";
import type { RowMachine } from "@/lib/row-machine";
import { useRowMachineStore } from "@/stores/row-machine-store";
import { useRowMachine } from "./useRowMachine";

afterEach(() => useRowMachineStore.setState({ self: null, machines: new Map() }));

const renders = new Map<number, number>();

function Row({ id }: { id: number }) {
  const machine = useRowMachine({ id, uuid: `feature-uuid-${id}` } as Feature);
  renders.set(id, (renders.get(id) ?? 0) + 1);
  return <span data-testid={`row-${id}`}>{machine?.name ?? "here"}</span>;
}

function machine(name: string, online = true): RowMachine {
  return { id: name, name, isSelf: false, online };
}

describe("useRowMachine", () => {
  it("re-renders only the rows whose machine changed", () => {
    renders.clear();
    useRowMachineStore.setState({
      machines: new Map([
        ["feature-uuid-1", machine("box")],
        ["feature-uuid-2", machine("mini")],
      ]),
    });
    render(
      <>
        <Row id={1} />
        <Row id={2} />
        <Row id={3} />
      </>,
    );
    expect(screen.getByTestId("row-1")).toHaveTextContent("box");
    const before = new Map(renders);

    // A new map, every machine object rebuilt; only row 2's machine differs.
    act(() =>
      useRowMachineStore.setState({
        machines: new Map([
          ["feature-uuid-1", machine("box")],
          ["feature-uuid-2", machine("mini", false)],
        ]),
      }),
    );
    expect(renders.get(1)).toBe(before.get(1));
    expect(renders.get(2)).toBe((before.get(2) ?? 0) + 1);
    expect(renders.get(3)).toBe(before.get(3));

    act(() =>
      useRowMachineStore.setState({ machines: new Map([["feature-uuid-2", machine("mini")]]) }),
    );
    expect(screen.getByTestId("row-1")).toHaveTextContent("here");
    expect(renders.get(3)).toBe(before.get(3));
  });
});
