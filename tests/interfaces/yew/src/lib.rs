//! Rust implementation of the same isolated view as panel.jsx.
use std::cell::RefCell;
use wasm_bindgen::prelude::*;
use yew::prelude::*;

#[derive(Default)]
struct Panel {
    editor: String,
    answers: [String; 4],
}

impl Component for Panel {
    type Message = (usize, String);
    type Properties = ();

    fn create(_: &Context<Self>) -> Self {
        Self::default()
    }

    fn update(&mut self, _: &Context<Self>, (index, text): Self::Message) -> bool {
        match self.answers.get_mut(index) {
            Some(row) => *row = text,
            None => self.editor = text,
        }
        true
    }

    fn view(&self, _: &Context<Self>) -> Html {
        html! {
            <main>
                <section aria-label="Código">
                    <h1>{"Órbita"}</h1>
                    <div id="editor"></div>
                    <output id="status">{&self.editor}</output>
                    <div id="terminal" aria-label="Terminal"></div>
                </section>
                <aside aria-label="Conversas">
                    {for self.answers.iter().enumerate().map(|(index, text)| html!{
                        <article key={index}>
                            <h2>{format!("Conversa {}", index + 1)}</h2>
                            <pre>{text}</pre>
                        </article>
                    })}
                </aside>
            </main>
        }
    }
}

thread_local! {
    static VIEW: RefCell<Option<AppHandle<Panel>>> = const { RefCell::new(None) };
}

#[wasm_bindgen]
pub fn mount() {
    VIEW.with(|view| *view.borrow_mut() = Some(yew::Renderer::<Panel>::new().render()));
}

#[wasm_bindgen]
pub fn update(index: usize, text: String) {
    VIEW.with(|view| view.borrow().as_ref().unwrap().send_message((index, text)));
}
