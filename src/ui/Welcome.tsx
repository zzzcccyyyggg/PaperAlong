import { useState, type ReactNode } from 'react';
import {
  ArrowRight,
  ArrowUpRight,
  BookOpen,
  Check,
  CheckCheck,
  ChevronDown,
  FilePlus2,
  FolderOpen,
  RotateCcw,
  Sparkles,
} from 'lucide-react';
import { useSite } from './Site';
import './welcome.css';

const examples = [
  {
    type: '精简表达',
    lead: '为评估街道绿荫对夏季步行体验的影响，研究团队选取了六条步行路线。',
    before: '研究人员对各路段的地表温度进行了测量。',
    after: '研究人员测量了各路段的地表温度。',
  },
  {
    type: '限定结论',
    lead: '本次调查仅在同一街区的三个晴天进行，受访者在有树荫的路段停留时间更长。',
    before: '这证明树荫能延长行人的停留时间。',
    after: '在本次调查中，树荫覆盖与较长的停留时间相关。',
  },
  {
    type: '补充细节',
    lead: '每隔一小时，研究人员记录一次温度。各测点的记录均从上午九时持续至下午五时。',
    before: '研究人员随后对数据进行了比较。',
    after: '研究人员随后比较了同一时段各测点的温度。',
  },
];

// The entire preview stays in this component. It neither opens a project nor calls a model.
function RevisionDemo() {
  const [index, setIndex] = useState(0);
  const [accepted, setAccepted] = useState(false);
  const example = examples[index];
  return (
    <section className="revision-demo" aria-label="模拟改稿演示">
      <div className="revision-page">
        <svg className="revision-clip" viewBox="0 0 32 70" fill="none" aria-hidden="true">
          <path
            d="M28 23V14a12 12 0 0 0-24 0v42a9 9 0 0 0 18 0V16a5.5 5.5 0 0 0-11 0v34"
            stroke="#bd9351"
            strokeWidth="3.6"
            strokeLinecap="round"
          />
        </svg>
        <div className="revision-running">
          <span>示例论文</span>
          <span>摘要</span>
        </div>
        <h2>城市绿荫与夏季步行体验</h2>
        <p aria-live="polite">
          {example.lead}
          <mark className={accepted ? 'revision-applied' : undefined}>
            {accepted ? example.after : example.before}
          </mark>
        </p>
        <div className="revision-lines" aria-hidden="true" />
      </div>
      <div className="revision-note">
        <div className="revision-label">
          {accepted ? <CheckCheck /> : <Sparkles />}
          {accepted ? '已采纳' : 'AI 修改建议'}
          <span>{example.type}</span>
        </div>
        <p>{accepted ? '原句：' + example.before : example.after}</p>
        <div className="revision-controls">
          <button
            className={accepted ? 'outline-btn' : 'main-btn'}
            onClick={() => setAccepted(!accepted)}
          >
            {accepted ? <RotateCcw /> : <Check />}
            {accepted ? '撤销修改' : '采纳建议'}
          </button>
          <button
            onClick={() => {
              setIndex((index + 1) % examples.length);
              setAccepted(false);
            }}
          >
            换个示例 <ArrowRight />
          </button>
        </div>
      </div>
    </section>
  );
}

const features = [
  ['Word 与 LaTeX', '导入已有文稿，或从空白页起笔。改好后导出 Word 修订稿或 TeX 源码。'],
  ['对照文献改写', '把参考文献放进项目。讨论时选取相关片段，随时回看出处。'],
  ['在手机上续写', '把项目保存到云端。在手机上记下想法，回到电脑继续打磨。'],
];

type Props = {
  create: () => void;
  local: () => void;
  sample: () => void;
  error: string;
  children: ReactNode;
};

export function Welcome({ create, local, sample, error, children }: Props) {
  const site = useSite();
  return (
    <main className="welcome">
      {error && (
        <div className="project-warning welcome-width" role="alert">
          {error}
        </div>
      )}
      <div className="welcome-cover">
        <div className="welcome-width welcome-pair">
          <div className="welcome-copy">
            <h1>
              和 <em>AI</em> 一起，
              <br />
              打磨你的<span>论文</span>
            </h1>
            <p>
              打开 Word 或 LaTeX 文稿，选中一段和 AI 讨论。
              <br />
              逐句对照修改建议，每一处取舍都由你决定。
            </p>
            <div className="welcome-actions">
              <button className="main-btn" onClick={local}>
                <FolderOpen /> 导入论文
              </button>
              <button className="outline-btn" onClick={create}>
                <FilePlus2 /> 新建论文
              </button>
            </div>
            <div className="welcome-types">
              支持 .docx、.tex 和 .paperalong<span>，也可直接拖入</span>
            </div>
            <div className="welcome-sample">
              <button onClick={sample}>
                <BookOpen /> 试读示例稿 <ArrowUpRight />
              </button>
              {children}
            </div>
          </div>
          <RevisionDemo />
        </div>
      </div>
      <section className="welcome-width welcome-features" id="features" aria-label="功能介绍">
        {features.map(([title, copy]) => (
          <div key={title}>
            <div className="welcome-figure" aria-hidden="true" />
            <h2>{title}</h2>
            <p>{copy}</p>
          </div>
        ))}
      </section>
      <section className="welcome-width welcome-help" id="help" aria-labelledby="help-heading">
        <h2 id="help-heading">常见问题</h2>
        <div>
          {[
            [
              '不登录可以先试试吗？',
              '可以。导入论文、新建论文和试读示例稿都无需登录。本机文稿请在离开前保存为 .paperalong 工作稿，下次打开就能接着改。',
            ],
            [
              '可以打开哪些文件？',
              '正文支持 Word（.docx）、UTF-8 编码的单文件 LaTeX（.tex）和 .paperalong 工作稿。PDF、BibTeX 和 RIS 等文件可以添加到项目文献库。',
            ],
            [
              'AI 会看到哪些内容？',
              '在发送预览里可以查看选文、上下文和附带的文献片段。主动让 AI 检索时，系统会先把选文和问题发给模型来生成检索词。首页演示使用预设示例，不会调用模型。',
            ],
            ...(site.hosted
              ? [
                  [
                    '哪些操作会产生模型用量？',
                    '讨论、改写和主动让 AI 检索文献会调用模型，检索和改写分别计算用量。普通编辑、云端保存和导出不调用模型。' +
                      (site.wallet ? '用量和余额可在「我的钱包」查看。' : ''),
                  ],
                ]
              : []),
          ].map(([question, answer]) => (
            <details key={question}>
              <summary>
                {question} <ChevronDown />
              </summary>
              <p>{answer}</p>
            </details>
          ))}
        </div>
      </section>
    </main>
  );
}
