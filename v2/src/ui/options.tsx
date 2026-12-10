import { createRoot } from "react-dom/client";
import { ToastProvider } from "./components";
import { Settings } from "./Settings";
import "./styles.css";

createRoot(document.getElementById("root")!).render(
  <ToastProvider>
    <div className="options-wrap">
      <h1>SDR 에이전트 설정</h1>
      <Settings />
    </div>
  </ToastProvider>,
);
