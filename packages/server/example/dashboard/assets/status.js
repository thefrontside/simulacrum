const connection = document.querySelector("#connection");
const services = document.querySelector("#services");
const endpoint = new URL("/events", location.href);
endpoint.protocol = location.protocol === "https:" ? "wss:" : "ws:";
const socket = new WebSocket(endpoint);
socket.addEventListener("close", () => {
  connection.textContent = "Disconnected";
});
socket.addEventListener("message", ({ data }) => {
  const { status } = JSON.parse(data);
  connection.textContent = "Connected";
  services.replaceChildren(
    ...Object.entries(status.services).map(([name, service]) => {
      const item = document.createElement("li");
      item.textContent = `${name}: ${service.state}`;
      if (name !== "simulacrum" && service.port) {
        const url = new URL("/_simulation/state", location.href);
        url.port = service.port;
        const link = document.createElement("a");
        link.href = url;
        link.textContent = "simulator state";
        item.append(" · ", link);
      }
      return item;
    }),
  );
});
