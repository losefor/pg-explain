import { fireEvent, render } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { TimeSeriesChart } from "./TimeSeriesChart.tsx";

const series = [
  { label: "commit", color: "#00f", points: [[1000, 5] as [number, number], [2000, 10] as [number, number]] },
];

describe("TimeSeriesChart", () => {
  it("renders a line path and an annotation marker within the domain", () => {
    const { container } = render(
      <TimeSeriesChart
        title="TPS"
        series={series}
        domain={[1000, 2000]}
        annotations={[{ t: 1500, color: "#f00", label: "regression: plan changed" }]}
        hoverT={null}
        onHover={() => {}}
        onZoom={() => {}}
      />,
    );
    // One line path for the series + a dashed vertical line for the annotation.
    expect(container.querySelector("path")).toBeTruthy();
    const annotationTitle = container.querySelector("title");
    expect(annotationTitle?.textContent).toContain("regression");
  });

  it("fires onZoom for a click-drag across the plot", () => {
    const onZoom = vi.fn();
    const { container } = render(
      <TimeSeriesChart
        title="TPS"
        series={series}
        domain={[1000, 2000]}
        hoverT={null}
        onHover={() => {}}
        onZoom={onZoom}
      />,
    );
    const svg = container.querySelector("svg");
    if (!svg) throw new Error("no svg");
    // happy-dom getBoundingClientRect returns zeros; drag deltas still exceed the 4px threshold.
    fireEvent.mouseDown(svg, { clientX: 100 });
    fireEvent.mouseMove(svg, { clientX: 300 });
    fireEvent.mouseUp(svg, { clientX: 300 });
    expect(onZoom).toHaveBeenCalledTimes(1);
  });
});
